"""Offline processor controls: standard library only, no models, containers or media."""
import importlib.util
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from datetime import timedelta

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("media_processor", Path(__file__).parents[1] / "apps" / "media-worker" / "process.py")
processor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(processor)


class SubtitleStages(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.work = self.root / "work"
        self.work.mkdir()
        self.models = self.root / "models"
        self.models.mkdir()
        self.sidecar = self.root / "subtitle.srt"
        self.sidecar.write_text("[DOOR CLOSES]\nHello.", encoding="utf-8")
        self.calls = []
        self.srt = SimpleNamespace(compose=lambda cues, **_kwargs: "\n".join(cue.content for cue in cues),
                                   Subtitle=lambda **kwargs: SimpleNamespace(**kwargs))
        def read(file):
            return [SimpleNamespace(content=file.read_text(encoding="utf-8"), end=timedelta(seconds=2))]
        def run(args, phase, *_args):
            self.calls.append((args, phase))
            if args[0] == "ffsubsync":
                Path(args[-1]).write_bytes(Path(args[args.index("-i") + 1]).read_bytes())
            elif args[-1].endswith("initial.srt"):
                Path(args[-1]).write_text("Extracted text", encoding="utf-8")
            elif args[-1].endswith("audio.wav"):
                Path(args[-1]).write_bytes(b"synthetic audio")
        self.patches = [
            patch.object(processor, "WORK", self.work),
            patch.object(processor, "MODELS", self.models),
            patch.object(processor, "Path", lambda value: self.sidecar if value == "/input/subtitle.srt" else Path(value)),
            patch.object(processor, "read_subtitles", read),
            patch.object(processor, "run", run),
            patch.dict(sys.modules, {"srt": self.srt}),
            patch.dict(os.environ, {"MEDIA_SUBTITLE_SOURCE_LANGUAGE": "en"}, clear=True),
        ]
        for value in self.patches:
            value.start()
        self.info = {"format": {"duration": "10"}, "streams": []}

    def tearDown(self):
        for value in reversed(self.patches):
            value.stop()
        self.temporary.cleanup()

    def test_selected_pipeline_stages_do_not_secretly_clean_or_synchronize(self):
        os.environ["MEDIA_SUBTITLE_STAGES"] = '["extract"]'
        output, metrics = processor.subtitles("subtitle-pipeline", self.info, "en")
        self.assertIn("[DOOR CLOSES]", output.read_text(encoding="utf-8"))
        self.assertEqual(self.calls, [])
        self.assertEqual(metrics["synchronization"], "unverified")
        self.assertEqual(metrics["stages"], ["extract"])

    def test_disabled_translation_is_not_an_english_file_mislabeled_as_dutch(self):
        os.environ["MEDIA_SUBTITLE_STAGES"] = '["extract","clean"]'
        with self.assertRaisesRegex(ValueError, "Source and output languages differ"):
            processor.subtitles("subtitle-pipeline", self.info, "nl")
        self.assertFalse((self.work / "output.srt").exists())

    def test_standalone_sync_does_not_run_cleanup_or_translation(self):
        output, metrics = processor.subtitles("sync", self.info, "en")
        self.assertIn("[DOOR CLOSES]", output.read_text(encoding="utf-8"))
        self.assertEqual([phase for _args, phase in self.calls], ["synchronizing"])
        self.assertEqual(metrics["synchronization"], "algorithm-completed")

    def test_missing_text_does_not_start_unselected_transcription(self):
        self.sidecar.unlink()
        os.environ["MEDIA_SUBTITLE_STAGES"] = '["extract","clean","translate","sync"]'
        with self.assertRaisesRegex(ValueError, "transcription was not selected"):
            processor.subtitles("subtitle-pipeline", self.info, "nl")
        self.assertEqual(self.calls, [])

    def test_transcription_preflights_translation_before_audio_extraction_or_model_loading(self):
        self.sidecar.unlink()
        os.environ["MEDIA_SUBTITLE_STAGES"] = '["transcribe"]'
        with self.assertRaisesRegex(ValueError, "select translation before transcription"):
            processor.subtitles("subtitle-pipeline", self.info, "nl")
        os.environ["MEDIA_SUBTITLE_STAGES"] = '["transcribe","translate"]'
        with self.assertRaisesRegex(ValueError, "not installed; no Frost fallback"):
            processor.subtitles("subtitle-pipeline", self.info, "nl")
        self.assertEqual(self.calls, [])
        self.assertFalse((self.work / "audio.wav").exists())

    def test_hi10p_compatibility_requires_explicit_sdr_and_never_admits_hdr_or_dovi(self):
        video = {"pix_fmt": "yuv420p10le", "color_transfer": "bt709"}
        self.assertFalse(processor.safe_sdr(video))
        self.assertTrue(processor.safe_sdr(video, compatibility=True))
        for unsafe in ({"pix_fmt": "yuv420p10le"}, {**video, "color_transfer": "smpte2084"},
                       {**video, "side_data_list": [{"side_data_type": "DOVI configuration record"}]}):
            self.assertFalse(processor.safe_sdr(unsafe, compatibility=True))

    def test_cpu_and_gpu_cannot_bypass_the_qualified_encoding_resolution(self):
        info = {"format": {"format_name": "matroska", "duration": "2"}, "streams": [
            {"codec_type": "video", "pix_fmt": "yuv420p", "width": 3840, "height": 2160}]}
        with patch.object(processor, "run") as run:
            for operation in ("transcode", "compatibility"):
                for gpu in (False, True):
                    with self.assertRaisesRegex(ValueError, "qualified 1080p"):
                        processor.encode(operation, info, gpu)
            run.assert_not_called()

    def test_one_tool_batches_require_embedded_extraction_first(self):
        self.sidecar.unlink()
        info = {**self.info, "streams": [{"codec_type": "subtitle", "codec_name": "subrip",
                                        "tags": {"language": "eng"}, "index": 3}]}
        with self.assertRaisesRegex(ValueError, "Extract embedded text first"):
            processor.subtitles("clean", info, "en")
        output, metrics = processor.subtitles("extract", info, "en")
        self.assertEqual(output.read_text(encoding="utf-8"), "Extracted text")
        self.assertEqual(metrics["stages"], ["extract"])

    def test_transcription_is_cpu_local_english_and_chooses_tagged_english_audio(self):
        directory = self.models / "whisper"
        directory.mkdir()
        (directory / "model.bin").touch()
        details = []
        class Model:
            def __init__(_self, _path, **kwargs):
                details.append(kwargs)
            def transcribe(_self, _file, **kwargs):
                details.append(kwargs)
                word = SimpleNamespace(start=0.1, end=1.0, word="Hello.")
                return iter([SimpleNamespace(words=[word], end=1.0)]), SimpleNamespace(language="fr")
        info = {**self.info, "streams": [
            {"codec_type": "audio", "index": 1, "tags": {"language": "fra"}},
            {"codec_type": "audio", "index": 2, "tags": {"language": "eng"}},
        ]}
        with patch.dict(sys.modules, {"faster_whisper": SimpleNamespace(WhisperModel=Model)}):
            output, metrics = processor.subtitles("transcribe", info, "en")
        self.assertEqual(output.read_text(encoding="utf-8"), "Hello.")
        self.assertEqual(metrics["language"], "en")
        self.assertIn("0:2", self.calls[0][0])
        self.assertEqual(details[0]["device"], "cpu")
        self.assertTrue(details[0]["local_files_only"])
        self.assertEqual(details[1]["task"], "translate")

    def test_translation_uses_installed_pairs_through_english_and_never_a_network_fallback(self):
        for pair in ("de-en", "en-nl"):
            directory = self.models / pair
            directory.mkdir()
            (directory / "model.bin").touch()
            (directory / "sentencepiece.model").touch()
        models = []
        class Translator:
            def __init__(_self, directory, **kwargs):
                models.append(Path(directory).name)
                self.assertEqual(kwargs["device"], "cpu")
            def translate_batch(_self, values, **_kwargs):
                return [SimpleNamespace(hypotheses=[["translated"]]) for _value in values]
        tokenizer = SimpleNamespace(encode=lambda text, **_kwargs: [text])
        modules = {"ctranslate2": SimpleNamespace(Translator=Translator),
                   "sentencepiece": SimpleNamespace(SentencePieceProcessor=lambda **_kwargs: tokenizer)}
        cue = SimpleNamespace(content="Hallo.")
        with patch.dict(sys.modules, modules):
            result = processor.translate([cue], "de", "nl")
            self.assertEqual(models, ["de-en", "en-nl"])
            self.assertEqual(result[0].content, "translated")
            with self.assertRaisesRegex(ValueError, "not installed; no Frost fallback"):
                processor.translate([cue], "fr", "nl")

    def test_track_plan_cannot_drop_video_all_audio_or_differ_from_the_probed_source(self):
        streams = [{"index": 0, "codec_type": "video", "codec_name": "h264"},
                   {"index": 1, "codec_type": "audio", "codec_name": "aac", "tags": {"language": "fra"}}]
        choices = [{"index": stream["index"], "type": stream["codec_type"], "codec": stream["codec_name"],
                    "rawLanguage": stream.get("tags", {}).get("language", ""), "title": "", "keep": True, "rename": False}
                   for stream in streams]
        self.assertEqual(processor.cleanup_tracks({"streams": streams}, {"streams": choices}), streams)
        choices[0]["keep"] = False
        with self.assertRaisesRegex(ValueError, "cannot remove video"):
            processor.cleanup_tracks({"streams": streams}, {"streams": choices})
        choices[0]["keep"] = True
        choices[1]["keep"] = False
        with self.assertRaisesRegex(ValueError, "at least one audio"):
            processor.cleanup_tracks({"streams": streams}, {"streams": choices})
        choices[1]["keep"] = True
        choices[1]["rawLanguage"] = "eng"
        with self.assertRaisesRegex(ValueError, "preview changed"):
            processor.cleanup_tracks({"streams": streams}, {"streams": choices})


if __name__ == "__main__":
    unittest.main()

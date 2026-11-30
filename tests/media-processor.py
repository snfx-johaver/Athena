"""Offline processor controls: standard library only, no models, containers or media."""
import importlib.util
import copy
import errno
import hashlib
import io
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from datetime import timedelta
from contextlib import ExitStack, contextmanager

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("media_processor", Path(__file__).parents[1] / "apps" / "media-worker" / "process.py")
processor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(processor)
accept_spec = importlib.util.spec_from_file_location("media_accept", Path(__file__).parents[1] / "apps" / "media-worker" / "accept.py")
acceptance = importlib.util.module_from_spec(accept_spec)
accept_spec.loader.exec_module(acceptance)
purge_spec = importlib.util.spec_from_file_location("media_purge", Path(__file__).parents[1] / "apps" / "media-worker" / "purge-backup.py")
purger = importlib.util.module_from_spec(purge_spec)
with patch.dict(sys.modules, {"accept": acceptance}):
    purge_spec.loader.exec_module(purger)


class BackupPurge(unittest.TestCase):
    @unittest.skipUnless(sys.platform.startswith("linux"), "Requires actual Linux directory handles")
    def test_native_acceptance_produces_the_exact_proof_for_metadata_only_purge(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            target, output = root / "movie.mkv", root / "review.mkv"
            target.write_bytes(b"previous movie")
            output.write_bytes(b"reviewed movie")
            backup = target.name + ".athena-" + "c" * 32 + ".original"
            original_hash = hashlib.sha256(target.read_bytes()).hexdigest()
            output_hash = hashlib.sha256(output.read_bytes()).hexdigest()
            receipt = acceptance.commit({"directory": str(root), "source": target.name, "target": target.name,
                "backup": backup, "output": str(output), "sourceSha256": original_hash,
                "targetSha256": original_hash, "outputSha256": output_hash})
            self.assertTrue(receipt["applied"])
            proof = receipt["verifiedStamps"]
            value = {"directory": str(root), "backupName": backup, "targetName": target.name,
                     "quarantineName": ".purge-" + "d" * 32, "originalSha256": original_hash,
                     "targetSha256": output_hash, "guards": [], "stamps": proof, "verifiedStamps": proof}
            with patch.object(purger, "checksum", side_effect=AssertionError("Purge must not read verified movie bytes")), \
                 patch.object(purger, "rename_exclusive", side_effect=OSError(errno.EINVAL, "NFS flag unsupported")):
                self.assertTrue(purger.purge(value)["purged"])
            self.assertEqual(target.read_bytes(), b"reviewed movie")
            self.assertEqual(output.read_bytes(), b"reviewed movie")
            self.assertEqual(list((root / backup).iterdir()), [])

    @unittest.skipUnless(sys.platform.startswith("linux"), "Requires actual Linux directory handles and renameat2")
    def test_linux_native_purge_and_exclusive_rename_preserve_competing_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            target, held = root / "movie.mkv", root / "held.mkv"
            target.write_bytes(b"accepted movie")
            held.write_bytes(b"held output")
            backup = root / ("movie.mkv.athena-" + "a" * 32 + ".original")
            backup.mkdir(mode=0o700)
            original = backup / "original"
            original.write_bytes(b"previous movie")
            value = {"directory": str(root), "backupName": backup.name, "targetName": target.name,
                     "quarantineName": ".purge-" + "b" * 32,
                     "originalSha256": hashlib.sha256(original.read_bytes()).hexdigest(),
                     "targetSha256": hashlib.sha256(target.read_bytes()).hexdigest(),
                     "guards": [{"file": str(held), "sha256": hashlib.sha256(held.read_bytes()).hexdigest()}],
                     "stamps": {"parent": purger.stamp(root.stat(), True), "backup": purger.stamp(backup.stat(), True),
                                "original": purger.stamp(original.stat()), "target": purger.stamp(target.stat())}}
            self.assertTrue(purger.purge(value)["purged"])
            self.assertEqual(list(backup.iterdir()), [])
            self.assertEqual(target.read_bytes(), b"accepted movie")
            self.assertEqual(held.read_bytes(), b"held output")
            original.write_bytes(b"preserve original")
            quarantine = backup / value["quarantineName"]
            quarantine.write_bytes(b"preserve competitor")
            descriptor = os.open(backup, os.O_RDONLY | os.O_DIRECTORY)
            try:
                with self.assertRaises(FileExistsError):
                    purger.rename_exclusive(descriptor, "original", quarantine.name)
                self.assertEqual(original.read_bytes(), b"preserve original")
                self.assertEqual(quarantine.read_bytes(), b"preserve competitor")
            finally:
                os.close(descriptor)

    @contextmanager
    def fixture(self, after_move=None, after_hash=None):
        with tempfile.TemporaryDirectory() as temporary, ExitStack() as stack:
            root = Path(temporary)
            backup = root / "movie.mkv.athena-original"
            backup.mkdir()
            target, original, held, dependency = root / "movie.mkv", backup / "original", root / "held.mkv", root / "batches.json"
            target.write_bytes(b"accepted movie")
            original.write_bytes(b"original movie")
            held.write_bytes(b"held review")
            dependency.write_bytes(b"settled dependencies")
            native = {key: getattr(os, key) for key in ("open", "close", "fstat", "stat", "listdir", "unlink", "mkdir", "rename", "rmdir")}
            directories = {100001: root, 100002: backup}
            descriptors = {}
            value = {"directory": str(root), "backupName": backup.name, "targetName": target.name,
                     "quarantineName": ".purge-fixture", "targetSha256": hashlib.sha256(target.read_bytes()).hexdigest(),
                     "originalSha256": hashlib.sha256(original.read_bytes()).hexdigest(),
                     "stamps": {"parent": purger.stamp(root.stat(), True), "backup": purger.stamp(backup.stat(), True),
                                "original": purger.stamp(original.stat()), "target": purger.stamp(target.stat())},
                     "guards": [{"file": str(dependency), "sha256": hashlib.sha256(dependency.read_bytes()).hexdigest()}]}
            def resolve(name, descriptor=None):
                return directories[descriptor] / name if descriptor in directories else Path(name)
            def opened(name, flags, mode=0o777, *, dir_fd=None):
                if flags & 0x40000000:
                    directory = resolve(name, dir_fd)
                    if directory == backup:
                        return 100002
                    self.assertEqual(directory.parent, backup)
                    directories[100003] = directory
                    return 100003
                descriptor = native["open"](resolve(name, dir_fd), flags, mode)
                descriptors[descriptor] = resolve(name, dir_fd)
                return descriptor
            def renamed(descriptor, source, destination):
                old, new = resolve(source, descriptor), resolve(destination, descriptor)
                os.link(old, new)
                native["unlink"](old)
                if after_move and source == "original":
                    after_move(root, backup, directories)
            checksum = purger.checksum
            def hashed(descriptor, name):
                result = checksum(descriptor, name)
                if after_hash:
                    after_hash(root, name)
                return result
            for mock in [
                patch.object(purger, "open_directory", return_value=100001),
                patch.object(purger, "verify_directory"),
                patch.object(purger, "rename_exclusive", side_effect=renamed),
                patch.object(purger, "checksum", side_effect=hashed),
                patch.object(acceptance, "release_pages"),
                patch.object(os, "O_DIRECTORY", 0x40000000, create=True),
                patch.object(os, "O_NOFOLLOW", 0, create=True),
                patch.object(os, "open", side_effect=opened),
                patch.object(os, "close", side_effect=lambda fd: None if fd in directories else native["close"](fd)),
                patch.object(os, "fstat", side_effect=lambda fd: native["stat"](directories[fd]) if fd in directories
                             else native["stat"](descriptors[fd]) if sys.platform == "win32" and fd in descriptors else native["fstat"](fd)),
                patch.object(os, "stat", side_effect=lambda name, *, dir_fd=None, follow_symlinks=True:
                             native["stat"](resolve(name, dir_fd), follow_symlinks=follow_symlinks)),
                patch.object(os, "listdir", side_effect=lambda fd: native["listdir"](directories[fd] if fd in directories else fd)),
                patch.object(os, "unlink", side_effect=lambda name, *, dir_fd=None: native["unlink"](resolve(name, dir_fd))),
                patch.object(os, "mkdir", side_effect=lambda name, mode=0o777, *, dir_fd=None: native["mkdir"](resolve(name, dir_fd), mode)),
                patch.object(os, "rename", side_effect=lambda source, target, *, src_dir_fd=None, dst_dir_fd=None:
                             native["rename"](resolve(source, src_dir_fd), resolve(target, dst_dir_fd))),
                patch.object(os, "rmdir", side_effect=lambda name, *, dir_fd=None: native["rmdir"](resolve(name, dir_fd))),
                patch.object(os, "fsync"),
            ]:
                stack.enter_context(mock)
            yield value, root, backup

    def test_purge_deletes_only_the_verified_original_and_preserves_current_and_held_output(self):
        with self.fixture() as (value, root, backup):
            result = purger.purge(value)
            self.assertEqual(result, {"purged": True, "bytes": len(b"original movie"),
                                     "currentFilesPreserved": True, "heldOutputsPreserved": True})
            self.assertEqual(list(backup.iterdir()), [])
            self.assertEqual((root / "movie.mkv").read_bytes(), b"accepted movie")
            self.assertEqual((root / "held.mkv").read_bytes(), b"held review")

    def test_verified_acceptance_identities_need_no_media_reads_but_changed_files_fail(self):
        for changed in (False, True):
            with self.fixture() as (value, root, backup):
                value["verifiedStamps"] = copy.deepcopy(value["stamps"])
                if changed:
                    (root / "movie.mkv").write_bytes(b"concurrent movie")
                native = purger.checksum
                reads = []
                def metadata_only(directory, name):
                    reads.append(name)
                    self.assertEqual(name, "batches.json", "Verified media purge must not re-read movie bytes")
                    return native(directory, name)
                with patch.object(purger, "checksum", side_effect=metadata_only):
                    if changed:
                        with self.assertRaisesRegex(ValueError, "identity changed"):
                            purger.purge(value)
                        self.assertTrue((backup / "original").exists())
                    else:
                        self.assertTrue(purger.purge(value)["purged"])
                        self.assertFalse((backup / "original").exists())
                self.assertTrue(reads, "Dependency content must still be checked")

    def test_nfs_unsupported_exclusive_rename_uses_private_directory_without_overwrite(self):
        for competing in (False, True):
            with self.fixture() as (value, root, backup):
                quarantine = backup / value["quarantineName"]
                if competing:
                    quarantine.mkdir()
                    (quarantine / "original").write_bytes(b"competitor")
                with patch.object(purger, "rename_exclusive", side_effect=OSError(errno.EINVAL, "NFS flag unsupported")):
                    if competing:
                        with self.assertRaises(ValueError):
                            purger.purge(value)
                        self.assertEqual((backup / "original").read_bytes(), b"original movie")
                        self.assertEqual((quarantine / "original").read_bytes(), b"competitor")
                    else:
                        self.assertTrue(purger.purge(value)["purged"])
                        self.assertEqual(list(backup.iterdir()), [])
                self.assertEqual((root / "movie.mkv").read_bytes(), b"accepted movie")

    def test_changed_hash_unexpected_contents_and_stale_metadata_never_delete(self):
        for mutation in ("hash", "contents", "stamp"):
            with self.fixture() as (value, _root, backup):
                if mutation == "hash":
                    value["originalSha256"] = "0" * 64
                elif mutation == "contents":
                    (backup / "unowned").write_bytes(b"preserve me")
                else:
                    value["stamps"]["original"]["ino"] = "0"
                with self.assertRaises(ValueError):
                    purger.purge(value)
                self.assertEqual((backup / "original").read_bytes(), b"original movie")

    def test_current_target_changed_after_quarantine_restores_the_original(self):
        def changed(root, _backup, _directories):
            (root / "movie.mkv").write_bytes(b"concurrent installed file")
        with self.fixture(after_move=changed) as (value, root, backup):
            with self.assertRaisesRegex(ValueError, "Current installed"):
                purger.purge(value)
            self.assertEqual((backup / "original").read_bytes(), b"original movie")
            self.assertEqual((root / "movie.mkv").read_bytes(), b"concurrent installed file")

    def test_replaced_backup_directory_is_not_unlinked_through_the_new_name(self):
        def changed(root, backup, directories):
            moved = root / "moved-owned-backup"
            backup.rename(moved)
            directories[100002] = moved
            backup.mkdir()
            (backup / "original").write_bytes(b"unowned replacement")
        with self.fixture(after_move=changed) as (value, root, backup):
            with self.assertRaisesRegex(ValueError, "Backup directory moved"):
                purger.purge(value)
            self.assertEqual((backup / "original").read_bytes(), b"unowned replacement")
            self.assertEqual((root / "moved-owned-backup" / "original").read_bytes(), b"original movie")

    def test_dependency_changing_during_checksum_is_refused_before_quarantine(self):
        def changed(root, name):
            if name == "batches.json":
                (root / name).write_bytes(b"new active dependency")
        with self.fixture(after_hash=changed) as (value, _root, backup):
            with self.assertRaisesRegex(ValueError, "checksum changed"):
                purger.purge(value)
            self.assertEqual((backup / "original").read_bytes(), b"original movie")

    def test_concurrent_original_after_quarantine_is_never_overwritten_or_deleted(self):
        def changed(_root, backup, _directories):
            (backup / "original").write_bytes(b"concurrent original")
        with self.fixture(after_move=changed) as (value, _root, backup):
            with self.assertRaisesRegex(ValueError, "Unexpected files"):
                purger.purge(value)
            self.assertEqual((backup / "original").read_bytes(), b"concurrent original")
            self.assertEqual((backup / value["quarantineName"]).read_bytes(), b"original movie")


class AcceptanceIO(unittest.TestCase):
    def fixture(self, total):
        events = []
        source = SimpleNamespace(remaining=total, digest=hashlib.sha256())
        target = SimpleNamespace(dirty=0, maximum=0, digest=hashlib.sha256())
        class Stream:
            def __init__(self, reading):
                self.reading = reading
            def __enter__(self):
                return self
            def __exit__(self, *_args):
                pass
            def read(self, size):
                count = min(size, source.remaining)
                source.remaining -= count
                chunk = b"x" * count
                source.digest.update(chunk)
                return chunk
            def write(self, chunk):
                target.dirty += len(chunk)
                target.maximum = max(target.maximum, target.dirty)
                if target.dirty > 16 * 1024 * 1024:
                    raise MemoryError("Planted dirty-page budget exceeded")
                target.digest.update(chunk)
                events.append(("write", len(chunk)))
                return len(chunk)
            def flush(self):
                events.append(("flush",))
            def fileno(self):
                return 20
        def sync(descriptor):
            self.assertEqual(descriptor, 20)
            events.append(("sync", target.dirty))
            target.dirty = 0
        def advice(descriptor, offset, length, mode):
            if descriptor == 20:
                self.assertEqual(target.dirty, 0, "Dirty output pages must be synced before discard advice")
            events.append(("advice", descriptor, offset, length, mode))
        return source, target, events, [
            patch.object(acceptance.os, "O_NOFOLLOW", 0, create=True),
            patch.object(acceptance.os, "open", side_effect=[10, 20]),
            patch.object(acceptance.os, "close"),
            patch.object(acceptance.os, "dup", return_value=11),
            patch.object(acceptance.os, "fstat", return_value=SimpleNamespace(st_mode=0o100600,
                st_dev=1, st_ino=2, st_uid=0, st_gid=0, st_size=total, st_mtime_ns=1, st_ctime_ns=1, st_nlink=1)),
            patch.object(acceptance.os, "fdopen", side_effect=lambda descriptor, *_args, **_kwargs: Stream(descriptor != 20)),
            patch.object(acceptance.os, "fsync", side_effect=sync),
            patch.object(acceptance.os, "POSIX_FADV_DONTNEED", 4, create=True),
            patch.object(acceptance.os, "posix_fadvise", side_effect=advice, create=True),
        ]

    def run_fixture(self, operation, total=33 * 1024 * 1024 + 17):
        source, target, events, patches = self.fixture(total)
        for value in patches:
            value.start()
        try:
            result = operation()
            return result, source, target, events
        finally:
            for value in reversed(patches):
                value.stop()

    def test_staging_syncs_within_the_dirty_budget_and_preserves_every_byte(self):
        _result, source, target, events = self.run_fixture(lambda: acceptance.stage_output(30, "/review/output"))
        self.assertEqual(source.remaining, 0)
        self.assertEqual(target.digest.hexdigest(), source.digest.hexdigest())
        self.assertLessEqual(target.maximum, 16 * 1024 * 1024)
        self.assertEqual(target.dirty, 0)
        self.assertEqual([event[1] for event in events if event[0] == "sync"],
                         [16 * 1024 * 1024, 16 * 1024 * 1024, 1024 * 1024 + 17])

    def test_sync_failure_stops_staging_without_claiming_durable_output(self):
        def operation():
            with patch.object(acceptance.os, "fsync", side_effect=OSError("Planted sync failure")):
                with self.assertRaisesRegex(OSError, "sync failure"):
                    acceptance.stage_output(30, "/review/output")
        _result, source, target, _events = self.run_fixture(operation)
        self.assertGreater(source.remaining, 0)
        self.assertLessEqual(target.maximum, 16 * 1024 * 1024)

    def test_cache_advice_failure_is_explicit_not_an_unbounded_success_fallback(self):
        def operation():
            with patch.object(acceptance.os, "posix_fadvise", side_effect=OSError("Planted advice failure")):
                with self.assertRaisesRegex(OSError, "advice failure"):
                    acceptance.stage_output(30, "/review/output")
        _result, source, _target, _events = self.run_fixture(operation)
        self.assertGreater(source.remaining, 0)

    def test_checksum_releases_read_windows_without_changing_the_digest(self):
        result, source, _target, events = self.run_fixture(lambda: acceptance.checksum(30, "original"))
        self.assertEqual(result[0], source.digest.hexdigest())
        self.assertEqual(source.remaining, 0)
        windows = [event[3] for event in events if event[0] == "advice"]
        self.assertEqual(windows, [16 * 1024 * 1024, 16 * 1024 * 1024, 1024 * 1024 + 17])


class ExecutionPolicy(unittest.TestCase):
    def test_input_pacing_is_bounded_and_legacy_default_remains_two(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(processor.input_read_rate(), "2")
        with patch.dict(os.environ, {"MEDIA_INPUT_READ_RATE": "4"}, clear=True):
            self.assertEqual(processor.input_read_rate(), "4")
        for value in ("0", "1", "8", "unlimited", "2.0", ""):
            with patch.dict(os.environ, {"MEDIA_INPUT_READ_RATE": value}, clear=True):
                with self.assertRaisesRegex(ValueError, "input pacing"):
                    processor.input_read_rate()
    def test_execution_limits_are_explicit_and_never_treat_invalid_values_as_unlimited(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(processor.execution_limits(), (0, 3600))
        with patch.dict(os.environ, {"MEDIA_MAX_RUNTIME_SECONDS": "43200", "MEDIA_STALL_SECONDS": "120"}, clear=True):
            self.assertEqual(processor.execution_limits(), (43200, 120))
        for name, value in (("MEDIA_MAX_RUNTIME_SECONDS", "-1"), ("MEDIA_MAX_RUNTIME_SECONDS", "604801"),
                            ("MEDIA_STALL_SECONDS", "0"), ("MEDIA_STALL_SECONDS", "86401"),
                            ("MEDIA_STALL_SECONDS", "1.5")):
            with patch.dict(os.environ, {name: value}, clear=True):
                with self.assertRaisesRegex(ValueError, "execution limits"):
                    processor.execution_limits()

    def test_only_new_phase_or_advancing_measurement_resets_progress(self):
        with patch.object(processor.time, "monotonic", return_value=10) as clock:
            processor._progress.update(last=0, marks={})
            processor.advance("encoding", 100)
            self.assertEqual(processor._progress["last"], 10)
            clock.return_value = 20
            processor.advance("encoding", 100)
            processor.advance("encoding", 99)
            self.assertEqual(processor._progress["last"], 10)
            processor.advance("encoding", 101)
            self.assertEqual(processor._progress["last"], 20)
            clock.return_value = 30
            processor.advance("hashing-output", 0)
            self.assertEqual(processor._progress["last"], 30)

    def test_independent_alarm_matches_policy_and_is_removed_after_completion(self):
        monitor = SimpleNamespace(start=lambda: None, join=lambda: None)
        with patch.object(processor.signal, "alarm", create=True) as alarm, \
                patch.object(processor.signal, "signal") as handler, \
                patch.object(processor.signal, "SIGALRM", 14, create=True), \
                patch.object(processor.threading, "Thread", return_value=monitor), \
                patch.dict(os.environ, {"MEDIA_MAX_RUNTIME_SECONDS": "43200"}, clear=True):
            with processor.progress_watchdog():
                self.assertEqual(alarm.call_args.args, (43200,))
                with self.assertRaisesRegex(TimeoutError, "watchdog"):
                    handler.call_args.args[1](14, None)
            self.assertEqual(alarm.call_args.args, (0,))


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

    def test_cpu_4k_does_not_relax_gpu_or_oversize_encoding_bounds(self):
        info = {"format": {"format_name": "matroska", "duration": "2"}, "streams": [
            {"codec_type": "video", "codec_name": "hevc", "pix_fmt": "yuv420p",
             "width": 3840, "height": 2160, "avg_frame_rate": "24/1", "color_transfer": "bt709",
             "color_primaries": "bt709", "color_space": "bt709", "color_range": "tv"}]}
        with patch.object(processor, "run") as run, patch.object(processor, "probe", return_value=info):
            for operation in ("transcode", "compatibility"):
                processor.encode(operation, info, False)
            self.assertEqual(run.call_count, 2)
            self.assertEqual(run.call_args.args[0][run.call_args.args[0].index("-color_trc") + 1], "bt709")
            changed = {**info, "streams": [{**info["streams"][0], "color_primaries": "unknown"}]}
            with patch.object(processor, "probe", return_value=changed):
                with self.assertRaisesRegex(ValueError, "SDR color evidence"):
                    processor.encode("transcode", info, False)
            run.reset_mock()
            for operation in ("transcode", "compatibility"):
                with self.assertRaisesRegex(ValueError, "CPU 4K bounds"):
                    processor.encode(operation, info, True)
                oversized = {**info, "streams": [{**info["streams"][0], "width": 7680}]}
                with self.assertRaisesRegex(ValueError, "CPU 4K bounds"):
                    processor.encode(operation, oversized, False)
            fast = {**info, "streams": [{**info["streams"][0], "avg_frame_rate": "120/1"}]}
            with self.assertRaisesRegex(ValueError, "at most 60 fps"):
                processor.encode("transcode", fast, False)
            run.assert_not_called()

    def hdr_info(self):
        return {"format": {"format_name": "matroska", "duration": "2"}, "streams": [
            {"codec_type": "video", "codec_name": "hevc", "pix_fmt": "yuv420p10le",
             "width": 3840, "height": 2160, "avg_frame_rate": "24/1",
             "color_transfer": "smpte2084", "color_primaries": "bt2020",
             "color_space": "bt2020nc", "color_range": "tv"}]}

    def test_dolby_preservation_never_treats_dual_layer_or_tag_only_input_as_qualified(self):
        info = self.hdr_info()
        container = SimpleNamespace(stdout=b'{"container":{"type":"Matroska"},"tracks":[{"id":0,"type":"video"}]}')
        with patch.object(processor.subprocess, "run", return_value=container), patch.object(processor, "run") as run:
            for profile in (4, 7):
                info["streams"][0]["side_data_list"] = [{"dv_profile": profile}]
                with self.assertRaisesRegex(ValueError, "Unsupported Dolby Vision profile"):
                    processor.encode("hdr-transcode", info, False)
            for record in ({"dv_profile": 8, "dv_bl_signal_compatibility_id": 1, "el_present_flag": 1},
                           {"dv_profile": 8, "dv_bl_signal_compatibility_id": 4, "el_present_flag": 0}):
                info["streams"][0]["side_data_list"] = [{**record, "rpu_present_flag": 1, "bl_present_flag": 1}]
                with self.assertRaisesRegex(ValueError, "single-layer profiles"):
                    processor.encode("hdr-transcode", info, False)
            info["streams"][0]["side_data_list"] = [{"dv_profile": 5, "dv_bl_signal_compatibility_id": 0,
                                                    "el_present_flag": 0, "rpu_present_flag": 1, "bl_present_flag": 1}]
            with patch.object(processor, "frame_metadata", return_value=[]):
                with self.assertRaisesRegex(ValueError, "profile tag alone"):
                    processor.encode("hdr-transcode", info, False)
            run.assert_not_called()

    def test_complete_frame_timestamp_inventory_rejects_empty_reversed_and_nonfinite_values(self):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / "timestamps.txt"
            for text in ("# timecode format v2\n", "0\n42\n41\n", "nan\n", "inf\n", "-1\n"):
                file.write_text(text)
                with self.assertRaises(ValueError):
                    processor.timestamp_count(file)
            file.write_text("# timecode format v2\n0\n41.666667\n83.333333\n")
            self.assertEqual(processor.timestamp_count(file), 3)
            final = Path(directory) / "output-timestamps.txt"
            final.write_text("# timestamp format v2\n0\n41.666667\n84\n")
            processor.verify_timestamps(file, final, 2)
            final.write_text("# timestamp format v2\n0\n42\n83.333333\n")
            with self.assertRaisesRegex(ValueError, "frame alignment"):
                processor.verify_timestamps(file, final, 2)

    def test_hdr_preservation_keeps_exact_static_metadata_and_never_uses_gpu(self):
        metadata = [{"side_data_type": "Mastering display metadata",
                     "red_x": "34000/50000", "red_y": "16000/50000",
                     "green_x": "13250/50000", "green_y": "34500/50000",
                     "blue_x": "7500/50000", "blue_y": "3000/50000",
                     "white_point_x": "15635/50000", "white_point_y": "16450/50000",
                     "max_luminance": "10000000/10000", "min_luminance": "50/10000"},
                    {"side_data_type": "Content light level metadata", "max_content": 1000, "max_average": 400}]
        info = self.hdr_info()
        with patch.object(processor, "frame_metadata", return_value=metadata), patch.object(processor, "verify_static_hdr"), \
                patch.object(processor, "probe", return_value=info), patch.object(processor, "run") as run:
            _output, metrics = processor.encode("hdr-transcode", info, False)
        params = run.call_args.args[0]
        self.assertIn("yuv420p10le", params)
        self.assertIn("master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,50)",
                      params[params.index("-x265-params") + 1])
        self.assertIn("max-cll=1000,400", params[params.index("-x265-params") + 1])
        self.assertEqual(metrics["outputDynamicRange"], "HDR10")

    def test_hdr_operations_refuse_gpu_unknown_color_and_dynamic_metadata(self):
        info = self.hdr_info()
        with patch.object(processor, "run") as run:
            for operation in ("hdr-transcode", "hdr-to-sdr"):
                with self.assertRaisesRegex(ValueError, "not Frost's GPU"):
                    processor.encode(operation, info, True)
            unknown = {**info, "streams": [{**info["streams"][0], "color_primaries": "unknown"}]}
            with self.assertRaisesRegex(ValueError, "explicit BT.2020"):
                processor.encode("hdr-transcode", unknown, False)
            with patch.object(processor, "frame_metadata", return_value=[
                    {"side_data_type": "HDR Dynamic Metadata SMPTE2094-40 (HDR10+)"}]):
                with self.assertRaisesRegex(ValueError, "never silently discard"):
                    processor.encode("hdr-transcode", info, False)
            run.assert_not_called()

    def test_tone_mapping_is_explicit_cpu_and_validates_actual_sdr_output(self):
        info = self.hdr_info()
        info["streams"][0]["side_data_list"] = [{"dv_profile": 5}]
        sdr = {**info, "streams": [{**info["streams"][0], "pix_fmt": "yuv420p",
                                  "color_transfer": "bt709", "color_primaries": "bt709",
                                  "color_space": "bt709", "side_data_list": []}]}
        with patch.object(processor, "frame_metadata", side_effect=[
                [{"side_data_type": "Dolby Vision Metadata"}], []]), \
                patch.object(processor, "probe", return_value=sdr), patch.object(processor, "run") as run:
            _output, metrics = processor.encode("hdr-to-sdr", info, False)
            args = run.call_args.args[0]
            self.assertIn("vulkan=media:0", args)
            self.assertIn("apply_dolbyvision=true", args[args.index("-vf") + 1])
            self.assertIn("hwdownload,format=rgba,scale=out_color_matrix=bt709", args[args.index("-vf") + 1])
            self.assertIn("type=DOVI_METADATA", args[args.index("-vf") + 1])
            self.assertEqual(metrics["sourceDynamicRange"], "Dolby Vision")
            self.assertEqual(metrics["outputDynamicRange"], "SDR")
        with patch.object(processor, "probe", return_value=info), patch.object(processor, "run"), \
                patch.object(processor, "frame_metadata", return_value=[{"side_data_type": "Dolby Vision Metadata"}]):
            with self.assertRaisesRegex(ValueError, "did not become SDR"):
                processor.encode("hdr-to-sdr", info, False)
        with patch.object(processor, "frame_metadata", return_value=[]), patch.object(processor, "run") as run:
            with self.assertRaisesRegex(ValueError, "profile tag alone"):
                processor.encode("hdr-to-sdr", info, False)
            run.assert_not_called()

    def test_later_dynamic_hdr_cannot_hide_behind_a_static_first_frame(self):
        xml = b'''<ffprobe><frames><frame media_type="video"/>
          <frame media_type="video"><side_data_list><side_data
            side_data_type="HDR Dynamic Metadata SMPTE2094-40 (HDR10+)"/>
          </side_data_list></frame></frames></ffprobe>'''
        process = SimpleNamespace(stdout=io.BytesIO(xml), stderr=io.BytesIO(),
                                  poll=lambda: 0, wait=lambda **_kwargs: 0)
        with patch.object(processor.subprocess, "Popen", return_value=process):
            with self.assertRaisesRegex(ValueError, "never silently discard"):
                processor.verify_static_hdr({})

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

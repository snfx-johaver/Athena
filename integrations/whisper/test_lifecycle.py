import asyncio
import json
import os
import unittest
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, patch

import app
from python_multipart import MultipartParser
from python_multipart.exceptions import MultipartParseError


class ModelLifecycleTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.previous_state = (
            app._model,
            app._model_name,
            app._inference_lock,
            app._model_activity,
            app._last_activity,
            app._model_users,
            app._model_ttl,
            app._model_snapshot_path,
        )
        app._model = None
        app._model_name = None
        app._inference_lock = asyncio.Lock()
        app._model_activity = asyncio.Event()
        app._last_activity = 0.0
        app._model_users = 0
        app._model_ttl = 300
        app._model_snapshot_path = None

    def tearDown(self):
        (
            app._model,
            app._model_name,
            app._inference_lock,
            app._model_activity,
            app._last_activity,
            app._model_users,
            app._model_ttl,
            app._model_snapshot_path,
        ) = self.previous_state

    def test_ttl_defaults_and_validates_against_server_contract(self):
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(app._configured_ttl(), 300)
        with patch.dict(os.environ, {"WHISPER__TTL": "-1"}):
            self.assertEqual(app._configured_ttl(), -1)
        with patch.dict(os.environ, {"WHISPER__TTL": "0"}):
            self.assertEqual(app._configured_ttl(), 0)
        with patch.dict(os.environ, {"WHISPER__TTL": "12"}):
            self.assertEqual(app._configured_ttl(), 12)
        for value in ("-2", "1.5", "invalid"):
            with self.subTest(value=value), patch.dict(os.environ, {"WHISPER__TTL": value}):
                with self.assertRaises(RuntimeError):
                    app._configured_ttl()

    async def test_idle_unloader_preserves_explicit_no_unload_mode(self):
        app._model = object()
        app._model_name = "pinned-model"

        self.assertFalse(await app._unload_if_idle(-1, now=100000.0))
        self.assertIsNotNone(app._model)

    async def test_model_unloads_only_after_full_idle_ttl(self):
        app._model = object()
        app._model_name = "pinned-model"
        app._last_activity = 100.0
        app._model_users = 1

        self.assertFalse(await app._unload_if_idle(10, now=109.999))
        app._model_users = 0
        self.assertFalse(await app._unload_if_idle(10, now=109.999))
        app._last_activity = 105.0
        self.assertFalse(await app._unload_if_idle(10, now=114.999))
        self.assertTrue(await app._unload_if_idle(10, now=115.0))
        self.assertIsNone(app._model)
        self.assertIsNone(app._model_name)

    async def test_negative_ttl_keeps_model_loaded_after_use(self):
        app._model = object()
        app._model_name = "pinned-model"
        app._model_ttl = -1

        async with app._model_lease():
            self.assertEqual(app._model_users, 1)
        self.assertIsNotNone(app._model)
        self.assertEqual(app._model_name, "pinned-model")
        self.assertEqual(app._model_users, 0)

    async def test_zero_ttl_unloads_after_last_active_use(self):
        app._model = object()
        app._model_name = "pinned-model"
        app._model_ttl = 0

        async with app._model_lease():
            self.assertEqual(app._model_users, 1)
            async with app._model_lease():
                self.assertEqual(app._model_users, 2)
            self.assertIsNotNone(app._model)
            self.assertEqual(app._model_users, 1)

        self.assertIsNone(app._model)
        self.assertIsNone(app._model_name)

    async def test_transcription_reloads_an_unloaded_model(self):
        expected_model = object()
        app._model_ttl = -1
        with patch.object(app, "_load_model", return_value=(expected_model, "pinned-model")), patch.object(
            app, "_transcribe", return_value={"text": "verified"}
        ):
            async with app._model_lease():
                result = await app._run_transcription(object(), "en", True)

        self.assertEqual(result["text"], "verified")
        self.assertIs(app._model, expected_model)
        self.assertEqual(app._model_name, "pinned-model")
        self.assertGreater(app._last_activity, 0)
        self.assertTrue(app._model_activity.is_set())

    async def test_idle_websocket_does_not_load_model(self):
        class DisconnectingWebSocket:
            query_params = {}
            client_state = app.WebSocketState.CONNECTED

            async def accept(self):
                pass

            async def receive(self):
                return {"type": "websocket.disconnect"}

        with patch.object(app, "_load_model") as load_model:
            await app.audio_transcription_stream(DisconnectingWebSocket())

        load_model.assert_not_called()

    async def test_lifespan_validates_snapshot_without_loading_model(self):
        with patch.dict(os.environ, {"WHISPER__TTL": "-1"}), patch.object(
            app, "_resolve_model_snapshot", return_value="/pinned/snapshot"
        ) as resolve_snapshot, patch.object(app, "_load_model") as load_model:
            async with app.lifespan(app.app):
                self.assertIsNone(app._model)
                self.assertEqual(app._model_snapshot_path, "/pinned/snapshot")

        resolve_snapshot.assert_called_once()
        load_model.assert_not_called()
        self.assertIsNone(app._model_snapshot_path)

    def test_explicit_model_is_validated_when_not_resident(self):
        app._model_name = None
        with patch.dict(os.environ, {}, clear=True):
            app._check_model("large-v3")


class MultipartParserTests(unittest.TestCase):
    def test_normal_file_upload_preserves_payload(self):
        chunks = []
        parser = MultipartParser(
            b"fixture",
            {"on_part_data": lambda data, start, end: chunks.append(data[start:end])},
        )
        parser.write(
            b'--fixture\r\nContent-Disposition: form-data; name="file"; filename="sample.wav"\r\n'
            b"Content-Type: audio/wav\r\n\r\nsynthetic-audio\r\n--fixture--\r\n"
        )
        parser.finalize()
        self.assertEqual(b"".join(chunks), b"synthetic-audio")

    def test_unbounded_part_headers_are_rejected_before_body(self):
        for headers in (b"X-Test: " + b"a" * 65536 + b"\r\n", b"X-Test: a\r\n" * 256):
            with self.subTest(header_bytes=len(headers)):
                chunks = []
                parser = MultipartParser(
                    b"fixture",
                    {"on_part_data": lambda data, start, end: chunks.append(data[start:end])},
                )
                with self.assertRaises(MultipartParseError):
                    parser.write(b"--fixture\r\n" + headers + b"\r\nbody\r\n--fixture--\r\n")
                self.assertEqual(chunks, [])


class MultipartHttpTests(unittest.IsolatedAsyncioTestCase):
    async def test_upload_and_header_rejection_use_the_fastapi_parser(self):
        @asynccontextmanager
        async def lease():
            yield

        valid_headers = (
            b'Content-Disposition: form-data; name="file"; filename="sample.wav"\r\n'
            b"Content-Type: audio/wav\r\n"
        )
        for extra_headers, expected_status in ((b"", 200), (b"X-Test: a\r\n" * 256, 400)):
            with self.subTest(expected_status=expected_status):
                body = b"--fixture\r\n" + valid_headers + extra_headers + b"\r\naudio\r\n--fixture--\r\n"
                messages = []
                scope = {
                    "type": "http",
                    "asgi": {"version": "3.0"},
                    "http_version": "1.1",
                    "method": "POST",
                    "scheme": "http",
                    "path": "/v1/audio/transcriptions",
                    "root_path": "",
                    "query_string": b"",
                    "headers": [(b"content-type", b"multipart/form-data; boundary=fixture")],
                    "client": ("127.0.0.1", 1234),
                    "server": ("fixture", 80),
                }

                async def receive():
                    return {"type": "http.request", "body": body, "more_body": False}

                async def send(message):
                    messages.append(message)

                with patch.object(app, "_decode_upload", new_callable=AsyncMock) as decode, patch.object(
                    app, "_run_transcription", new_callable=AsyncMock,
                    return_value={"text": "synthetic", "language": "en"},
                ) as transcribe, patch.object(app, "_model_lease", lease):
                    await app.app(scope, receive, send)
                    self.assertEqual(messages[0]["status"], expected_status)
                    if expected_status == 200:
                        decode.assert_awaited_once_with(b"audio")
                        transcribe.assert_awaited_once()
                        self.assertEqual(json.loads(messages[-1]["body"])["text"], "synthetic")
                    else:
                        decode.assert_not_awaited()
                        transcribe.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()

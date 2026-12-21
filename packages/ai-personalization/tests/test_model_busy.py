import pytest

import assistant
import settings

BUSY = "503 UNAVAILABLE. {'error': {'code': 503, 'message': 'This model is currently experiencing high demand.'}}"


class _Models:
    def __init__(self, fail_times):
        self.calls, self.fail_times = 0, fail_times

    def generate_content(self, **_):
        self.calls += 1
        if self.calls <= self.fail_times:
            raise RuntimeError(BUSY)
        return type("R", (), {"text": '{"title": "ok"}'})()


def _setup(monkeypatch, fail_times):
    models = _Models(fail_times)
    monkeypatch.setattr(settings, "_client", type("C", (), {"models": models})())
    monkeypatch.setattr(settings, "count_llm_call", lambda kind="calls": None)
    monkeypatch.setattr(settings.time, "sleep", lambda s: None)
    return models


def test_a_short_overload_is_retried(monkeypatch):
    models = _setup(monkeypatch, fail_times=2)
    assert settings.gemini_model().generate_content("hi").text == '{"title": "ok"}'
    assert models.calls == 3


def test_a_long_overload_becomes_a_plain_busy_error(monkeypatch):
    _setup(monkeypatch, fail_times=99)
    with pytest.raises(settings.ModelBusy, match="busy right now"):
        settings.gemini_model().generate_content("hi")


def test_specialist_shows_the_busy_message_not_the_raw_error(monkeypatch):
    _setup(monkeypatch, fail_times=99)
    chunks = [{"n": 1, "id": "c1", "document": "Book", "content": "Group roles help.", "heading": "Unit 1",
               "page_start": 1, "page_end": 1, "book_page_start": 1, "book_page_end": 1}]
    out = assistant.run_agent("worksheet", chunks, [{"role": "user", "content": "noise in class"}])
    assert out["status"] == "error"
    assert out["text"] == settings.MODEL_BUSY_MESSAGE
    assert "503" not in out["text"]


def test_escalation_still_reaches_a_mentor_when_the_model_is_busy(monkeypatch):
    _setup(monkeypatch, fail_times=99)
    out = assistant.run_agent("escalation", [], [{"role": "user", "content": "help"}], "Two students cry before tests")
    assert out["status"] != "error"
    assert "Two students cry" in str(out.get("card") or out.get("text"))

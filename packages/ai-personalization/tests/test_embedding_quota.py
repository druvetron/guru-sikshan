import pytest

import rag
import settings

DAILY = ("429 RESOURCE_EXHAUSTED {'quotaId': 'EmbedContentRequestsPerDayPerProjectPerModel-FreeTier', "
         "'retryDelay': '120s'}")


class _Models:
    def __init__(self):
        self.calls = 0

    def embed_content(self, **_):
        self.calls += 1
        raise RuntimeError(DAILY)


class _Client:
    def __init__(self):
        self.models = _Models()


def test_used_up_daily_quota_skips_vector_search_until_reset(monkeypatch):
    client = _Client()
    monkeypatch.setattr(settings, "GEMINI_API_KEY", "test")
    monkeypatch.setattr(settings, "_client", client)
    monkeypatch.setattr(settings, "count_llm_call", lambda kind="calls": None)
    monkeypatch.setattr(rag, "_query_embed_blocked_until", 0.0)

    with pytest.raises(rag.EmbeddingQuota):
        rag._embed(["how do I calm a noisy class"], "RETRIEVAL_QUERY")
    assert client.models.calls == 1          # no quick retries on a daily quota

    with pytest.raises(rag.EmbeddingQuota):
        rag._embed(["another question"], "RETRIEVAL_QUERY")
    assert client.models.calls == 1          # not called again before the reset

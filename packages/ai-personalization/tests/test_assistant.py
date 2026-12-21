import assistant


def test_decide_waits_for_marker():
    assert assistant._decide("OUT_") is None
    assert assistant._decide("OUT_OF_CONTEXT") == "out_of_context"
    assert assistant._decide("Out of context") == "out_of_context"
    assert assistant._decide("ANS") is None
    assert assistant._decide("ANSWER: Try the") == "answered"
    assert assistant._decide("Try the I-Message activity") == "answered"


def test_router():
    assert assistant.route("Make a lesson plan for this") == "lesson_plan"
    assert assistant.route("give me a worksheet for class 8") == "worksheet"
    assert assistant.route("Can you say this in Hindi?") == "translator"
    assert assistant.route("I want to talk to a mentor") == "escalation"
    assert assistant.route("How long does it take?") == "coach"


def test_citations_checked_against_pinned_chunks():
    chunks = [{"n": 1}, {"n": 2}]
    assert assistant._valid_cites("Use [1] and [3] then [2]", chunks) == [1, 2]
    assert assistant._strip_bad_cites("Use [1] and [3]", chunks) == "Use [1] and "


def test_out_of_context_without_chunks_is_fixed_text():
    events = list(assistant._chat_events([], [], "How do I reduce exam stress?"))
    assert '"verdict": "out_of_context"' in events[0]
    assert assistant.OUT_OF_CONTEXT in events[-1]


def test_agents_decline_without_chunks():
    out = assistant.run_agent("lesson_plan", [], [], "")
    assert out["status"] == "declined" and out["text"] == assistant.OUT_OF_CONTEXT

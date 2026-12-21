import os

import pytest

import ingest


def test_heading_detection():
    assert ingest.heading_of("Unit 7: Managing Emotions") == ("unit", "Unit 7: Managing Emotions")
    assert ingest.heading_of("ACTIVITY 5 \u201cI-Message\u201d \u2013 Managing Anger")[0] == "activity"
    assert ingest.heading_of("Chapter IV Coping with Stress")[1].startswith("Chapter IV")
    assert ingest.heading_of("The unit of measurement is the metre and it is used widely in science class") is None


def test_chunks_start_at_headings_and_carry_them():
    pages = [
        "Unit 1: Self Awareness\n" + "Knowing yourself helps. " * 30,
        "Activity 1: Who am I\n" + "Students write five things about themselves. " * 30,
        "Activity 2: My strengths\n" + "Pairs list each other's strengths. " * 30,
    ]
    chunks = ingest.chunk_pages(pages, [11, 12, 13])
    headings = [c["heading"] for c in chunks]
    assert headings[0] == "Unit 1: Self Awareness"
    assert any(h == "Unit 1: Self Awareness \u203a Activity 1: Who am I" for h in headings)
    assert any(h and h.endswith("Activity 2: My strengths") for h in headings)
    act2 = next(c for c in chunks if c["content"].startswith("Activity 2"))
    assert act2["page_start"] == 3 and act2["book_page_start"] == 13
    assert all(c["char_count"] <= 1500 for c in chunks)


def test_bare_unit_label_after_first_activity_files_it_under_the_new_unit():
    pages = [
        "Activity 6 : Helping Hands\n" + "Students help each other. " * 40,
        "Activity 1 : How Do I Manage Anger?\nUnit : 7\n" + "People express anger in different ways. " * 40,
    ]
    chunks = ingest.chunk_pages(pages)
    anger = next(c for c in chunks if "How Do I Manage Anger" in c["content"])
    assert anger["heading"] == "Unit 7 \u203a Activity 1: How Do I Manage Anger?"


def test_overlap_and_indexes():
    pages = ["Line number %d of a long page about classroom routines and rules." % i for i in range(200)]
    chunks = ingest.chunk_pages(["\n".join(pages)])
    assert [c["chunk_index"] for c in chunks] == list(range(len(chunks)))
    assert chunks[1]["content"].split("\n")[0] in chunks[0]["content"]  # overlap carried over


def test_page_numbers_split_one_digit_per_line():
    text, n = ingest.split_page_number("1\n5\n5\nWorksheet\nSome text")
    assert n == 155 and text.startswith("Worksheet")
    text, n = ingest.split_page_number("Some text\nmore\n42")
    assert n == 42 and "42" not in text
    assert ingest.split_page_number("Plain text\nno number")[1] is None


def test_book_page_numbers_fill_gaps_and_drop_outliers():
    printed = [None, None, 1, 2, None, 4, 99, 6, 7, None]
    out = ingest.book_page_numbers(printed)
    assert out[2:10] == [1, 2, 3, 4, 5, 6, 7, 8]   # gap filled, 99 rejected
    assert out[0] is None and out[1] is None        # would be 0 / -1: front matter
    assert ingest.book_page_numbers([None] * 10) == [None] * 10


def test_contents_pages_are_marked():
    toc = "\n".join(f"Activity {i} Something useful ........ {i * 3}" for i in range(1, 12))
    chunks = ingest.chunk_pages([toc])
    assert chunks[0]["kind"] == "contents"


def test_garbled_legacy_font_text():
    kruti = "fodkl dh izfØ;k esa cPpksa dks ;g crk;k tkrk gS fd os vius fopkjksa dks dSls O;Dr djsa " * 3
    assert ingest.looks_garbled(kruti)
    assert not ingest.looks_garbled("Life skills help students handle stress, anger and peer pressure. " * 5)


PDF = os.path.expanduser("~/Downloads/Life_Skills_Class_VIII_trimmed.pdf")


@pytest.mark.skipif(not os.path.exists(PDF), reason="sample book not available")
def test_real_book():
    pages, report, warnings = ingest.extract_pdf_pages(open(PDF, "rb").read(), use_ocr=False)
    book = ingest.book_page_numbers(report["printed_numbers"])
    chunks = ingest.chunk_pages(pages, book)
    offset = sum(1 for b in book if b)
    content = [c for c in chunks if c["kind"] == "content"]
    print(f"\npages={len(pages)} chunks={len(chunks)} content={len(content)} offset={offset} "
          f"empty={len(report['empty'])} garbled={report['garbled']} warnings={warnings}")
    print("headings sample:", sorted({c['heading'] for c in content if c['heading']})[:12])
    assert len(pages) > 200 and len(content) > 300
    assert sum(1 for c in content if c["heading"]) > len(content) * 0.5
    assert book[162] == 155 and book[19] == 10       # printed numbers, not PDF pages
    assert not content[50]["content"].startswith("1\n")


def test_one_page_pdf_keeps_its_page_number():
    chunks = ingest.chunk_pages(["Activity 1: Quiet Signal\n" + "Raise your hand and wait. " * 20], paged=True)
    assert chunks[0]["page_start"] == 1


def test_broken_pdf_gets_a_plain_message():
    with pytest.raises(ValueError, match="could not be opened"):
        ingest.extract_pdf_pages(b"%PDF-1.4\n" + b"garbage " * 50, use_ocr=False)

"""Expand against the built-in reader, on pages chosen to be hard for a plain HTML reader.

    with_keys.py .venv/bin/python bench/web_readers.py          # DEEPSEEK_API_KEY and EXPAND_API_KEY in env

Each page has a question whose answer was checked by hand in a browser on 2026-10-15. For each
reader: whether the page came back at all, whether the answer is anywhere in its text, the time and
size, and whether DeepSeek, given the first 24,000 characters (and nothing else), answers right.
Readers: `builtin` (execution.fetch_url), `expand` (the whole page) and `expand-question` (only the
passages Expand's Highlights returns for the question). Results: bench/results/web-readers-<date>.json.
"""
import json
import os
import re
import sys
import time
import urllib.request
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from integra_runtime import webread                       # noqa: E402
from integra_runtime.execution import fetch_url           # noqa: E402

# (kind, url, question, answer pattern or None when no answer could be checked by hand)
PAGES = [
    ('plain', 'https://en.wikipedia.org/wiki/Rosa_Luxemburg', 'On what date was Rosa Luxemburg born?', r'5 March 1871|March 5,? 1871'),
    ('plain', 'https://stripe.com/pricing', "What is Stripe's standard fee for domestic card payments in the US?", r'2\.9\s*%\s*\+\s*(30\s*¢|\$?0?\.30|30 ?cents)'),
    ('table', 'https://www.figma.com/pricing/', "What does a Full seat on Figma's Organization plan cost per month?", r'\$\s*55\b'),
    ('table', 'https://github.com/pricing', 'Which GitHub plans include SAML single sign-on?', r'Enterprise'),
    ('table', 'https://www.notion.com/pricing', 'Which Notion plans include SAML SSO?', r'(?s)(?=.*Business)(?=.*Enterprise)'),
    ('table', 'https://linear.app/pricing', 'Which Linear plans include SAML single sign-on?', r'Enterprise'),
    ('data', 'https://ourworldindata.org/grapher/life-expectancy', "What was Nigeria's life expectancy in 2023 according to this chart?", r'54\.[45]'),
    ('file', 'https://arxiv.org/pdf/1706.03762', 'What BLEU score did the big Transformer reach on WMT 2014 English-to-German?', r'28\.4'),
    ('video', 'https://www.youtube.com/watch?v=UF8uR6Z6KLc', 'With what words does Steve Jobs end this speech?', r'(?i)stay hungry.{0,5}stay foolish'),
    ('blocked', 'https://www.crunchbase.com/organization/anthropic', 'In what year was Anthropic founded?', r'2021'),
    ('blocked', 'https://www.tesla.com/model3', 'What is this page about?', None),
    ('blocked', 'https://www.g2.com/products/notion/reviews', 'What is Notion rated on this page?', None),
    ('app', 'https://www.airbnb.com/', 'What does this page offer?', None),
]
LIMIT = 24000


def ask(question, text):
    body = {'model': 'deepseek-flash', 'temperature': 0, 'max_tokens': 2000, 'messages': [
        {'role': 'system', 'content': 'Answer the question from the page text only, in one or two sentences. '
                                      'If the text does not contain the answer, reply NOT FOUND.'},
        {'role': 'user', 'content': f'Page text:\n\n{text[:LIMIT]}\n\nQuestion: {question}'}]}
    request = urllib.request.Request('https://api.deepseek.com/v1/chat/completions', json.dumps(body).encode(),
                                     {'Authorization': 'Bearer ' + os.environ['DEEPSEEK_API_KEY'], 'Content-Type': 'application/json'})
    with urllib.request.urlopen(request, timeout=120) as response:
        return json.load(response)['choices'][0]['message']['content'].strip()


def read(reader, url, question):
    started = time.monotonic()
    try:
        if reader == 'builtin':
            row = fetch_url(url, 1_000_000, timeout=30)
        else:
            row = webread.fetch(url, 1_000_000, looking_for=question if reader == 'expand-question' else None, timeout=150)
        return row.get('text', ''), None, time.monotonic() - started
    except Exception as exc:
        return '', f'{type(exc).__name__}: {exc}'[:200], time.monotonic() - started


def main():
    rows = []
    for kind, url, question, pattern in PAGES:
        for reader in ('builtin', 'expand', 'expand-question'):
            text, error, seconds = read(reader, url, question)
            readable = len(re.sub(r'[^\w]+', '', text))       # PDF bytes and empty shells score near nothing useful
            row = {'kind': kind, 'url': url, 'reader': reader, 'seconds': round(seconds, 1), 'chars': len(text),
                   'error': error, 'in_text': bool(pattern and re.search(pattern, text, re.S)) if pattern else None}
            if text and pattern and not error:
                answer = ask(question, text)
                row.update(answer=answer, right=bool(re.search(pattern, answer, re.S)))
            elif pattern:
                row.update(answer=None, right=False)
            else:
                row.update(answer=ask(question, text) if text else None, right=None)
            row['readable_chars'] = readable
            rows.append(row)
            print(json.dumps({k: v for k, v in row.items() if k != 'url'} | {'page': url.split('//')[1][:40]}), flush=True)
    out = Path(__file__).parent / 'results' / f'web-readers-{date.today()}.json'
    out.write_text(json.dumps(rows, indent=1))
    print('\nreader            right  answer-in-text  reached  median s  median chars')
    for reader in ('builtin', 'expand', 'expand-question'):
        mine = [r for r in rows if r['reader'] == reader]
        graded = [r for r in mine if r['right'] is not None]
        reached = sum(1 for r in mine if not r['error'] and r['readable_chars'] > 500)
        secs = sorted(r['seconds'] for r in mine); chars = sorted(r['chars'] for r in mine)
        print(f"{reader:16} {sum(r['right'] for r in graded):3}/{len(graded)}   {sum(bool(r['in_text']) for r in graded):3}/{len(graded)}        "
              f"{reached:3}/{len(mine)}   {secs[len(secs)//2]:6.1f}   {chars[len(chars)//2]:9,}")


if __name__ == '__main__':
    main()

"""Run in the model image against its actual tokenizer, without loading weights."""

import argparse
from pathlib import Path

from transformers.utils.chat_template_utils import _compile_jinja_template


parser = argparse.ArgumentParser()
parser.add_argument("--original", required=True)
parser.add_argument("--patched", required=True)
args = parser.parse_args()
original = _compile_jinja_template(Path(args.original).read_text())
patched = _compile_jinja_template(Path(args.patched).read_text())


def render(template, messages, **kwargs):
    return template.render(
        messages=messages, tools=[], add_generation_prompt=True,
        enable_thinking=False, **kwargs
    )


def blocks(messages):
    return [
        {**m, "content": [{"type": "text", "text": m["content"]}]}
        if isinstance(m.get("content"), str) else m
        for m in messages
    ]


messages = [
    {"role": "system", "content": "Follow the user's instructions.\nUse actual tools."},
    {"role": "user", "content": "Say one."},
    {"role": "assistant", "content": "One."},
    {"role": "user", "content": "Say two."},
]
baseline = render(original, messages)
broken = render(original, blocks(messages))
fixed = render(patched, blocks(messages))
assert "[{'type': 'text'" in broken, "Original control must reproduce block pollution"
assert broken != baseline, "Original string and block prompts must differ"
assert fixed == baseline, "Patched blocks must render exactly like original strings"
assert render(patched, messages) == baseline, "Plain text output must remain byte-identical"

for text in ['[{"type":"text","text":"intentional literal JSON"}]', "", "One.\nTwo.", "\U0001f332"]:
    varied = [*messages[:2], {"role": "assistant", "content": text}, messages[-1]]
    assert render(patched, blocks(varied)) == render(original, varied), text

multipart = blocks(messages)
multipart[0]["content"] = [
    {"type": "text", "text": "Follow the user's instructions.\n"},
    {"type": "text", "text": "Use actual tools."},
]
assert render(patched, multipart) == baseline

for role in ["assistant", "system", "tool"]:
    invalid = {"role": role, "content": [{"type": "image"}]}
    bad = [invalid, messages[-1]] if role == "system" else [messages[0], invalid, messages[-1]]
    try:
        render(patched, bad)
    except Exception as error:
        assert "Expected text content" in str(error)
    else:
        raise AssertionError(f"Unsupported {role} content was silently discarded")

for kind, tag in [("audio", "<so_embedding>"), ("image", "<image>"), ("video", "<video>")]:
    multimodal = [
        messages[0],
        {"role": "user", "content": [{"type": kind}, {"type": "text", "text": "Describe this."}]},
    ]
    expected = render(original, multimodal)
    assert tag in expected, "Multimodal control must contain the modality placeholder"
    assert render(patched, multimodal) == expected

for reasoning in ["", "Reasoning to preserve."]:
    cycle = [
        messages[0], messages[1],
        {"role": "assistant", "content": "Checking.", "reasoning_content": reasoning,
         "tool_calls": [{"function": {"name": "lookup", "arguments": {"query": "weather"}}}]},
        {"role": "tool", "content": '{"temperature": 18}'}, messages[-1],
    ]
    expected = render(original, cycle)
    assert "<function=lookup>" in expected and "<tool_response>" in expected
    assert render(patched, blocks(cycle)) == expected

print("nemotron-template-render: original failure control; exact string/block equivalence; "
      "literal JSON, multipart, invalid content, reasoning, tool cycle and multimodal preservation passed")

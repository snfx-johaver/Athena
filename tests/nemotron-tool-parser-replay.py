"""Offline synthetic replay against the installed vLLM parser; no model or tools."""

import json

import regex

from vllm.tool_parsers.qwen3coder_tool_parser import Qwen3CoderToolParser
from vllm.tool_parsers.utils import ChatCompletionToolsParam


def parser(tools):
    instance = object.__new__(Qwen3CoderToolParser)
    instance.tools = [ChatCompletionToolsParam.model_validate(tool) for tool in tools]
    instance.tool_call_parameter_regex = regex.compile(
        r"<parameter=(.*?)(?:</parameter>|(?=<parameter=)|(?=</function>)|$)",
        regex.DOTALL,
    )
    return instance


def tool(name, properties):
    return {
        "type": "function",
        "function": {
            "name": name,
            "parameters": {"type": "object", "properties": properties},
        },
    }


def parse(instance, name, fields):
    xml = name + ">\n" + "".join(
        f"<parameter={key}>\n{value}\n</parameter>\n"
        for key, value in fields.items()
    )
    call = instance._parse_xml_function_call(xml)
    assert call is not None
    return {"name": call.function.name, "arguments": call.function.arguments}


executive = {"schema_version": 1, "items": []}
identifier = "openclaw:snfx-board-publisher:presentation_publish_board"
declared = [tool("tool_call", {"id": {"type": "string"}, "args": {"type": "object"}})]
direct = parse(
    parser(declared), "presentation_publish_board",
    {"executive": json.dumps(executive)},
)
wrapped = parse(
    parser(declared), "tool_call",
    {"id": identifier, "args": json.dumps({"executive": executive})},
)
known = parse(
    parser([tool("presentation_publish_board", {"executive": {"type": "object"}})]),
    "presentation_publish_board", {"executive": json.dumps(executive)},
)
assert isinstance(json.loads(direct["arguments"])["executive"], str)
assert isinstance(json.loads(wrapped["arguments"])["args"]["executive"], dict)
assert isinstance(json.loads(known["arguments"])["executive"], dict)
print(json.dumps({"direct": direct, "wrapped": wrapped, "known": known}))

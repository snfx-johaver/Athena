'use strict';

const MAX_WAKE_MODEL_BYTES = 16 * 1024 * 1024;

function inspectWakeModel(buffer) {
  function fail(message) {
    const error = new Error(message);
    error.status = 400;
    throw error;
  }
  if (!Buffer.isBuffer(buffer) || buffer.length < 16 || buffer.length > MAX_WAKE_MODEL_BYTES) {
    fail('Upload a self-contained ONNX classifier of at most 16 MB');
  }
  let budget = 100000;
  function fields(bytes) {
    let offset = 0;
    function integer() {
      let value = 0, scale = 1;
      for (let count = 0; count < 10 && offset < bytes.length; count++) {
        const byte = bytes[offset++];
        value += (byte & 127) * scale;
        if (!(byte & 128)) return value;
        scale *= 128;
      }
      fail('Invalid ONNX protobuf integer');
    }
    const result = [];
    while (offset < bytes.length) {
      if (--budget < 0) fail('Wake model is too complex');
      const tag = integer(), wire = tag % 8, number = Math.floor(tag / 8);
      if (!Number.isSafeInteger(tag) || !number) fail('Invalid ONNX protobuf field');
      let value;
      if (wire === 0) value = integer();
      else if (wire === 2 || wire === 1 || wire === 5) {
        const length = wire === 2 ? integer() : wire === 1 ? 8 : 4;
        if (!Number.isSafeInteger(length) || length < 0 || offset + length > bytes.length) fail('Truncated ONNX model');
        value = bytes.subarray(offset, offset + length);
        offset += length;
      } else fail('Unsupported ONNX protobuf encoding');
      result.push({ number, wire, value });
    }
    return result;
  }
  const get = (list, number) => list.find(field => field.number === number)?.value;
  const all = (list, number) => list.filter(field => field.number === number).map(field => field.value);
  const nested = value => {
    if (!Buffer.isBuffer(value)) fail('Invalid ONNX model structure');
    return fields(value);
  };
  const model = fields(buffer);
  if (!Number.isInteger(get(model, 1)) || get(model, 1) < 3) fail('Upload an ONNX model, not an audio or text file');
  if (all(model, 20).length || all(model, 25).length) fail('Export an inference-only classifier without model-local functions');
  const graph = nested(get(model, 7));
  if (all(graph, 15).length) fail('Wake classifiers cannot contain sparse initializers');
  const initializers = new Set();
  for (const tensor of all(graph, 5)) {
    const info = nested(tensor);
    if (all(info, 13).length || get(info, 14) === 1) fail('Export a self-contained model without external weight files');
    const name = get(info, 8);
    if (Buffer.isBuffer(name)) initializers.add(name.toString('utf8'));
  }
  for (const node of all(graph, 1)) {
    const info = nested(node);
    const operation = get(info, 4);
    if (!Buffer.isBuffer(operation)) fail('ONNX node has no operation');
    if (['If', 'Loop', 'Scan'].includes(operation.toString('utf8'))) fail('Wake classifiers cannot contain control-flow graphs');
    for (const attribute of all(info, 5)) {
      const attr = nested(attribute);
      if (all(attr, 6).length || all(attr, 11).length) fail('Wake classifiers must use a flat graph');
      if (all(attr, 22).length || all(attr, 23).length) fail('Wake classifiers cannot contain sparse tensor attributes');
      for (const tensor of [...all(attr, 5), ...all(attr, 10)]) {
        const data = nested(tensor);
        if (all(data, 13).length || get(data, 14) === 1) fail('Export a self-contained model without external weight files');
      }
    }
  }
  function signature(value) {
    const info = nested(value);
    const name = get(info, 1);
    if (!Buffer.isBuffer(name)) fail('ONNX tensor has no name');
    const tensor = nested(get(nested(get(info, 2)), 1));
    if (get(tensor, 1) !== 1) fail('Wake model inputs and outputs must use float32');
    const dimensions = all(nested(get(tensor, 2)), 1).map(dimension => {
      const dim = nested(dimension);
      return get(dim, 2) ? null : get(dim, 1);
    });
    return { name: name.toString('utf8'), dimensions };
  }
  const inputs = all(graph, 11).filter(value => {
    const name = get(nested(value), 1);
    return !Buffer.isBuffer(name) || !initializers.has(name.toString('utf8'));
  }).map(signature);
  const outputs = all(graph, 12).map(signature);
  if (inputs.length !== 1 || outputs.length !== 1
    || inputs[0].dimensions.length !== 3
    || ![null, 1].includes(inputs[0].dimensions[0])
    || inputs[0].dimensions[1] !== 16 || inputs[0].dimensions[2] !== 96
    || !outputs[0].dimensions.every(dimension => dimension === null || dimension === 1)) {
    fail('Use an openWakeWord classifier with float32 [1, 16, 96] input and one probability output');
  }
  return { inputName: inputs[0].name, outputName: outputs[0].name };
}

module.exports = { MAX_WAKE_MODEL_BYTES, inspectWakeModel };

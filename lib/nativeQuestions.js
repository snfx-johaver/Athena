'use strict';

const { actionFingerprint } = require('./approvalContracts');

const bounded = (value, limit) => typeof value === 'string' && value.trim().length > 0
  && value.length <= limit && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);

function projectQuestion(question, binding, now = Date.now()) {
  if (!question || question.status !== 'pending' || question.sessionKey !== binding.sessionKey
      || question.agentId !== binding.agentId || question.runId !== binding.runId
      || !bounded(question.id, 255) || !Number.isSafeInteger(question.createdAtMs)
      || !Number.isSafeInteger(question.expiresAtMs) || question.expiresAtMs <= now
      || question.expiresAtMs <= question.createdAtMs || !Array.isArray(question.questions)
      || question.questions.length < 1 || question.questions.length > 4) return null;
  const ids = new Set();
  const questions = [];
  for (const item of question.questions) {
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(item?.questionId || '')
        || ['__proto__', 'prototype', 'constructor'].includes(item.questionId) || ids.has(item.questionId)
        || !bounded(item.header, 200) || !bounded(item.question, 4000)
        || item.multiple === true || !Array.isArray(item.options)
        || item.options.length < 2 || item.options.length > 4) return null;
    ids.add(item.questionId);
    const labels = new Set();
    const options = [];
    for (const option of item.options) {
      if (!bounded(option?.label, 400) || labels.has(option.label)
          || option.description !== undefined && (typeof option.description !== 'string'
            || option.description.length > 2000)) return null;
      labels.add(option.label);
      options.push({ label: option.label, ...(option.description ? { description: option.description } : {}) });
    }
    questions.push({ questionId: item.questionId, header: item.header, question: item.question, options });
  }
  const projected = { id: question.id, sessionKey: binding.sessionKey, agentId: binding.agentId,
    runId: binding.runId, createdAtMs: question.createdAtMs, expiresAtMs: question.expiresAtMs, questions };
  return { ...projected, fingerprint: actionFingerprint(projected) };
}

async function listNativeQuestions(request, binding) {
  const response = await request('question.list', {});
  if (!response || !Array.isArray(response.questions) || response.questions.length > 500) {
    throw new Error('Native question list is unavailable or incomplete');
  }
  const owned = response.questions.filter(question => question?.sessionKey === binding.sessionKey
    && question.agentId === binding.agentId && question.runId === binding.runId && question.status === 'pending'
    && (!Number.isSafeInteger(question.expiresAtMs) || question.expiresAtMs > Date.now()));
  const items = owned.map(question => projectQuestion(question, binding));
  if (items.some(item => !item) || new Set(items.map(item => item.id)).size !== items.length) {
    throw new Error('Native question is unsupported or invalid');
  }
  return items;
}

async function answerNativeQuestion(request, binding, input) {
  if (!input || !bounded(input.id, 255) || !/^[a-f0-9]{64}$/.test(input.fingerprint || '')
      || !input.answers || typeof input.answers !== 'object' || Array.isArray(input.answers)) {
    throw new Error('Invalid native question answer');
  }
  const snapshot = (await request('question.get', { id: input.id }))?.question;
  const question = projectQuestion(snapshot, binding);
  if (!question || question.fingerprint !== input.fingerprint
      || Object.keys(input.answers).length !== question.questions.length) {
    throw new Error('Native question changed or is no longer pending');
  }
  const answers = {};
  for (const item of question.questions) {
    const answer = input.answers[item.questionId];
    if (!Object.hasOwn(input.answers, item.questionId) || typeof answer !== 'string'
        || !item.options.some(option => option.label === answer)) {
      throw new Error('Native question answer is not an offered option');
    }
    answers[item.questionId] = [answer];
  }
  const result = await request('question.resolve', { id: question.id, answers: { answers } });
  if (result?.status !== 'answered' || actionFingerprint(result.answers) !== actionFingerprint({ answers })) {
    throw new Error('Native question decision was not confirmed');
  }
  return { submitted: true };
}

module.exports = { projectQuestion, listNativeQuestions, answerNativeQuestion };

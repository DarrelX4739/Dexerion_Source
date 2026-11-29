'use strict';

// No filesystem, renderer or profile state here. The caller passes one
// account's task list and reference index. Task ordering/reminders are owned
// by tasks.js, and never receive the references index.
const { randomUUID } = require('node:crypto');
const { sortTasks } = require('./tasks');
const { webLink, pageTitle } = require('./library-web-link');

const MAX_TASK_REFERENCES = 12;
const MAX_ACCOUNT_REFERENCES = 256;
const MAX_ROWS_INSPECTED = 1024;
const TASK_ID = /^[a-zA-Z0-9_-]{1,96}$/;
const REFERENCE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const MAX_DATE = 8_640_000_000_000_000;

const validTaskId = id => typeof id === 'string' && TASK_ID.test(id) &&
  id !== '__proto__' && id !== 'constructor' && id !== 'prototype';
const validReferenceId = id => typeof id === 'string' && REFERENCE_ID.test(id);
const validDate = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_DATE;
const fail = reason => ({ ok: false, reason });

// Share Reading Queue's HTTP(S), credential and untrusted-title rules. Use
// WHATWG canonical spelling for deduplication without altering the exact
// page path, search, or fragment. Never copy page bodies, notes, or cookies.
function normalizeTaskReferenceSource(value) {
  const link = webLink(value?.url);
  return link ? { ...link, title: pageTitle(value.title, link.site) } : null;
}

function sanitizeTaskReferences(raw) {
  const referencesByTask = Object.create(null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return referencesByTask;
  let seen = 0, total = 0;
  for (const taskId of Object.keys(raw)) {
    if (seen++ >= MAX_ROWS_INSPECTED || total >= MAX_ACCOUNT_REFERENCES) break;
    if (!validTaskId(taskId) || !Array.isArray(raw[taskId])) continue;
    const references = [], urls = new Set(), ids = new Set();
    for (const row of raw[taskId].slice(0, MAX_ROWS_INSPECTED)) {
      if (references.length >= MAX_TASK_REFERENCES || total >= MAX_ACCOUNT_REFERENCES) break;
      if (!validReferenceId(row?.id) || !validDate(row.savedAt) || ids.has(row.id)) continue;
      const source = normalizeTaskReferenceSource(row);
      if (!source || urls.has(source.url)) continue;
      ids.add(row.id);
      urls.add(source.url);
      references.push({ ...source, id: row.id, savedAt: row.savedAt });
      total++;
    }
    if (references.length) referencesByTask[taskId] = references;
  }
  return referencesByTask;
}

function accountSnapshot(rawTasks, rawReferences) {
  const tasks = sortTasks(rawTasks).filter(task => validTaskId(task.id));
  const referencesByTask = sanitizeTaskReferences(rawReferences);
  const taskIds = new Set(tasks.map(task => task.id));
  // Removed tasks are never displayed or recreated by a reference operation.
  for (const id of Object.keys(referencesByTask)) {
    if (!taskIds.has(id)) delete referencesByTask[id];
  }
  return { tasks, referencesByTask };
}

function listTaskReferences(rawTasks, rawReferences) {
  const { tasks, referencesByTask } = accountSnapshot(rawTasks, rawReferences);
  return tasks.filter(task => !task.done || referencesByTask[task.id])
    .map(({ id, title, dueMs, hasTime, done }) => ({
      id, title, dueMs, hasTime, done, references: referencesByTask[id] || [],
    }));
}

function attachTaskReference(rawTasks, rawReferences, taskId, value, savedAt = Date.now()) {
  if (!validTaskId(taskId)) return fail('stale');
  const { tasks, referencesByTask } = accountSnapshot(rawTasks, rawReferences);
  if (!tasks.some(task => task.id === taskId && !task.done)) return fail('stale');
  const source = normalizeTaskReferenceSource(value);
  if (!source || !validDate(savedAt)) return fail('unavailable');
  const references = referencesByTask[taskId] || [];
  if (references.some(row => row.url === source.url)) return fail('duplicate');
  if (references.length >= MAX_TASK_REFERENCES) return fail('full');
  if (Object.values(referencesByTask).reduce((sum, rows) => sum + rows.length, 0) >= MAX_ACCOUNT_REFERENCES) {
    return fail('account-full');
  }
  const reference = { ...source, id: randomUUID(), savedAt };
  referencesByTask[taskId] = [...references, reference];
  return { ok: true, referencesByTask, reference };
}

function findTaskReference(rawTasks, rawReferences, taskId, referenceId) {
  if (!validTaskId(taskId) || !validReferenceId(referenceId)) return null;
  return accountSnapshot(rawTasks, rawReferences).referencesByTask[taskId]?.find(ref => ref.id === referenceId) || null;
}

function removeTaskReference(rawTasks, rawReferences, taskId, referenceId) {
  if (!validTaskId(taskId) || !validReferenceId(referenceId)) return fail('stale');
  const { referencesByTask } = accountSnapshot(rawTasks, rawReferences);
  const references = referencesByTask[taskId];
  if (!references?.some(reference => reference.id === referenceId)) return fail('stale');
  const remaining = references.filter(reference => reference.id !== referenceId);
  if (remaining.length) referencesByTask[taskId] = remaining;
  else delete referencesByTask[taskId];
  return { ok: true, referencesByTask };
}

module.exports = {
  MAX_TASK_REFERENCES, MAX_ACCOUNT_REFERENCES, normalizeTaskReferenceSource, sanitizeTaskReferences,
  listTaskReferences, attachTaskReference, findTaskReference, removeTaskReference,
};

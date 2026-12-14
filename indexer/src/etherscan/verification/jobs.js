/**
 * In-memory job tracking for async verification.
 * Each job has: guid, status, message.
 */

const crypto = require('crypto');

const jobs = new Map();

// Periodic cleanup: remove completed/failed jobs older than 1 hour
setInterval(() => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [guid, job] of jobs) {
    if (job.completedAt && job.completedAt < cutoff) {
      jobs.delete(guid);
    }
  }
}, 5 * 60 * 1000);

function createJob() {
  const guid = crypto.randomUUID();
  jobs.set(guid, { status: 'Pending in queue', completedAt: null });
  return guid;
}

function updateJob(guid, status, completedAt) {
  const job = jobs.get(guid);
  if (job) {
    job.status = status;
    if (completedAt) job.completedAt = completedAt;
  }
}

function getJob(guid) {
  return jobs.get(guid) || null;
}

module.exports = { createJob, updateJob, getJob };

const express = require('express');
const { v4: uuidv4 } = require('uuid');

const app = express();
const PORT = 3000;
app.use(express.json());

// Global state
let jobQueue = [];
let workers = [];
let workerIdCounter = 1;
const MAX_WORKERS = 5;
const BOOT_TIME = 5000;
const HEARTBEAT_TIMEOUT = 30000;

// Helper function to add job to queue
function addToQueue(job) {
  jobQueue.push(job);
}

// Helper function to get next job from queue
function getNextJob() {
  return jobQueue.shift();
}

// Helper function to check if queue is empty
function isQueueEmpty() {
  return jobQueue.length === 0;
}

// Create a new worker
function createWorker() {
  const worker = {
    id: `worker-${workerIdCounter++}`,
    state: 'booting',
    currentJob: null,
    lastHeartbeat: Date.now()
  };
  workers.push(worker);
  console.log(`[${new Date().toISOString()}] Worker ${worker.id} created`);
  return worker;
}

// Find an idle worker
function findIdleWorker() {
  for (let i = 0; i < workers.length; i++) {
    if (workers[i].state === 'idle') {
      return workers[i];
    }
  }
  return null;
}

// Update worker heartbeat
function updateHeartbeat(worker) {
  worker.lastHeartbeat = Date.now();
}

// Change worker state
function changeWorkerState(worker, newState) {
  console.log(`[${new Date().toISOString()}] Worker ${worker.id}: ${worker.state} -> ${newState}`);
  worker.state = newState;
  updateHeartbeat(worker);
}

// Assign job to worker
function assignJobToWorker(worker, job) {
  worker.currentJob = job;
  changeWorkerState(worker, 'busy');
  console.log(`[${new Date().toISOString()}] Job ${job.jobId} assigned to ${worker.id}`);
}

// Worker finishes job
function finishJob(worker) {
  const job = worker.currentJob;
  worker.currentJob = null;
  changeWorkerState(worker, 'idle');
  console.log(`[${new Date().toISOString()}] Worker ${worker.id} completed job ${job.jobId}`);
  return job;
}

// Boot worker (async)
async function bootWorker(worker) {
  console.log(`[${new Date().toISOString()}] Booting ${worker.id}...`);

  return new Promise((resolve) => {
    setTimeout(() => {
      if (worker.state === 'booting') {
        changeWorkerState(worker, 'idle');
        console.log(`[${new Date().toISOString()}] ${worker.id} is now ready`);
        runScheduler();
      }
      resolve();
    }, BOOT_TIME);
  });
}

// Execute job (async)
async function executeJob(job, worker) {
  console.log(`[${new Date().toISOString()}] Executing ${job.jobId} on ${worker.id} (${job.duration}s)`);

  const duration = job.duration * 1000;

  return new Promise((resolve) => {
    setTimeout(() => {
      if (worker.currentJob && worker.currentJob.jobId === job.jobId) {
        finishJob(worker);
        runScheduler();
      }
      resolve();
    }, duration);
  });
}

// Main scheduler
function runScheduler() {
  console.log(`[${new Date().toISOString()}] Scheduler running...`);

  while (true) {
    // Check if queue is empty
    if (isQueueEmpty()) {
      console.log(`[${new Date().toISOString()}] No jobs in queue`);
      break;
    }

    // Try to find idle worker
    const idleWorker = findIdleWorker();

    if (idleWorker) {
      // We have idle worker, assign job
      const job = getNextJob();
      assignJobToWorker(idleWorker, job);
      executeJob(job, idleWorker);
      continue;
    }

    // No idle worker, check if we can create new one
    if (workers.length < MAX_WORKERS) {
      const worker = createWorker();
      bootWorker(worker);
      break;
    } else {
      console.log(`[${new Date().toISOString()}] No idle workers and max limit reached`);
      break;
    }
  }
}

// Check health of all workers
function checkAllWorkersHealth() {
  const now = Date.now();

  for (let i = 0; i < workers.length; i++) {
    const worker = workers[i];

    if (worker.state === 'offline') continue;

    const timeSinceHeartbeat = now - worker.lastHeartbeat;

    if (timeSinceHeartbeat > HEARTBEAT_TIMEOUT) {
      console.log(`[${new Date().toISOString()}] Worker ${worker.id} failed health check`);

      if (worker.currentJob) {
        console.log(`[${new Date().toISOString()}] Re-queueing job ${worker.currentJob.jobId} from failed worker`);
        addToQueue(worker.currentJob);
        worker.currentJob = null;
      }

      worker.state = 'offline';
      runScheduler();
    }
  }
}

// Start health check interval
setInterval(checkAllWorkersHealth, 10000);

// Health endpoint
app.get('/health', async (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString()
  });
});

// Job submission endpoint (single job)
app.post('/job', async (req, res) => {
  const { task, duration } = req.body;

  // Validation
  if (!task || !duration) {
    return res.status(400).json({ error: 'Missing task or duration' });
  }

  if (duration <= 0) {
    return res.status(400).json({ error: 'Duration must be positive' });
  }

  // Create job object
  const job = {
    jobId: uuidv4(),
    task: task,
    duration: duration,
    submittedAt: new Date().toISOString(),
    status: 'queued'
  };

  console.log(`[${new Date().toISOString()}] New job: ${job.jobId} (${task}, ${duration}s)`);

  // Add to queue
  addToQueue(job);

  // Run scheduler
  runScheduler();

  // Send response
  res.json({
    jobId: job.jobId,
    status: 'queued'
  });
});

// Multiple jobs submission endpoint
app.post('/jobs', async (req, res) => {
  const jobs = req.body;

  // Validation
  if (!Array.isArray(jobs)) {
    return res.status(400).json({ error: 'Request body must be an array of jobs' });
  }

  if (jobs.length === 0) {
    return res.status(400).json({ error: 'Jobs array cannot be empty' });
  }

  const createdJobs = [];
  const errors = [];

  // Process each job
  for (let i = 0; i < jobs.length; i++) {
    const { task, duration } = jobs[i];

    // Validate each job
    if (!task || !duration) {
      errors.push({ index: i, error: 'Missing task or duration' });
      continue;
    }

    if (duration <= 0) {
      errors.push({ index: i, error: 'Duration must be positive' });
      continue;
    }

    // Create job object
    const job = {
      jobId: uuidv4(),
      task: task,
      duration: duration,
      submittedAt: new Date().toISOString(),
      status: 'queued'
    };

    console.log(`[${new Date().toISOString()}] New job: ${job.jobId} (${task}, ${duration}s)`);

    // Add to queue
    addToQueue(job);
    createdJobs.push({
      jobId: job.jobId,
      task: job.task,
      duration: job.duration,
      status: 'queued'
    });
  }

  // Run scheduler
  runScheduler();

  // Send response
  res.json({
    success: true,
    jobsCreated: createdJobs.length,
    jobs: createdJobs,
    errors: errors.length > 0 ? errors : undefined
  });
});

// Status endpoint
app.get('/status', async (req, res) => {
  const workerList = workers.map(w => ({
    id: w.id,
    state: w.state,
    currentJob: w.currentJob ? w.currentJob.jobId : null
  }));

  res.json({
    queuedJobs: jobQueue.length,
    workers: workerList
  });
});

// Start server
app.listen(PORT, () => {
  console.log(`[${new Date().toISOString()}] Server started on port ${PORT}`);
  console.log(`[${new Date().toISOString()}] Max workers: ${MAX_WORKERS}`);
  console.log(`[${new Date().toISOString()}] Boot time: ${BOOT_TIME}ms`);
});

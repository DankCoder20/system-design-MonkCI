# Design Document - Job Scheduling System


**Project:** Monk CI - Job Scheduler with Worker Management

---

## 1. Introduction

So basically this project is like a mini CI/CD system (think GitHub Actions   but super simplified). You submit jobs through an API, they get queued up, and workers pick them up and execute them. 

The main goal was to understand how scheduling works in real systems without all the fancy stuff 

---

## 2. Overall Architecture & Data Flow

### High-Level Components

```
┌─────────────┐
│   Client    │
└──────┬──────┘
       │ HTTP POST /job
       ▼
┌─────────────────┐
│   API Server    │  (Express.js)
└────────┬────────┘
         │
         ▼
┌────────────────┐
│   Job Queue    │  (Array - FIFO)
└────────┬───────┘
         │
         ▼
┌────────────────┐
│   Scheduler    │  (Main Brain)
└────┬───────────┘
     │
     ├──────┐
     │      │
     ▼      ▼
┌────────┐ ┌────────┐
│Worker 1│ │Worker 2│ ... (up to MAX_WORKERS)
└────────┘ └────────┘
```

### Data Flow Step-by-Step

1. **Client submits job** → POST /job with `{task, duration}`
2. **API receives** → Creates job object with unique ID
3. **Job added to queue** → Pushed to `jobQueue` array
4. **Scheduler triggered** → `runScheduler()` called
5. **Scheduler logic:**
   - Checks if queue has jobs
   - Looks for idle worker
   - If found → assign job
   - If not found → create new worker (if under limit)
6. **Worker executes job** → Simulated with setTimeout
7. **Job completes** → Worker goes back to idle
8. **Scheduler triggered again** → Process next job

---

## 3. Job Scheduling Logic

### The Scheduler Function

The scheduler is basically a while loop that runs whenever something changes in the system (event-driven).

**When does the scheduler run?**
- New job submitted
- Worker finishes booting
- Job completes
- Worker fails

**What does it do?**

```
while (true):
    if queue is empty:
        break

    idle_worker = find_idle_worker()

    if idle_worker exists:
        job = get_next_job()
        assign_job(idle_worker, job)
        execute_job(job, idle_worker)
        continue  // keep going, maybe more jobs

    if workers.count < MAX_WORKERS:
        create_new_worker()
        boot_worker()
        break 
    else:
        break  
```

**Key Points:**
- FIFO queue (first in, first out)
- Always tries to use existing idle workers first
- Only creates new worker if needed AND under limit
- Non-blocking - uses async/await for booting and execution

---

## 4. Worker State Transitions

Workers have 4 possible states:

```
    START
      │
      ▼
  ┌─────────┐
  │ BOOTING │  (5 seconds)
  └────┬────┘
       │
       ▼
  ┌────────┐
  │  IDLE  │◄──────┐
  └────┬───┘       │
       │           │
       │ job assigned
       │           │
       ▼           │
  ┌────────┐      │
  │  BUSY  │──────┘
  └────┬───┘  job done
       │
       │ (timeout)
       ▼
  ┌─────────┐
  │ OFFLINE │
  └─────────┘
```

### Valid Transitions:

| From    | To      | Trigger                    |
|---------|---------|----------------------------|
| booting | idle    | Boot timer completes       |
| idle    | busy    | Job assigned               |
| busy    | idle    | Job completes              |
| any     | offline | Health check fails         |

### Important Rules:
- A worker can only have 1 job at a time
- Once offline, worker is basically dead (doesn't come back)
- Heartbeat updated on every state change

---

## 5. Concurrency Handling

### Problem: Multiple Jobs at Same Time

When you submit like 5 jobs simultaneously, things could get messy if not handled properly.

### Our Approach:

**1. Single Job Queue 
- All jobs go into one array

- `Array.push()` and `Array.shift()` is used.
- Could have also used a Queue class for better time compleximty implementation tho

**2. Worker State Check**
- Before assigning job, we check `worker.state === 'idle'`
- State changes are synchronous
- No two jobs can be assigned to same worker

**3. Scheduler Runs Synchronously**
- Even though jobs execute async, the scheduler itself runs sync
- One scheduler execution at a time
- New jobs wait for current scheduler run to finish

**Example:**
```
Time 0ms:  Job1, Job2, Job3 submitted
Time 1ms:  All 3 in queue
Time 2ms:  Scheduler runs once
           - Creates worker1, worker2, worker3
Time 5002ms: All workers become idle
Time 5003ms: Scheduler triggered (by first worker)
             - Assigns Job1 to worker1
             - Assigns Job2 to worker2
             - Assigns Job3 to worker3
```



---

## 6. Tech Stack Choices

| Component | Technology | Why? |
|-----------|-----------|------|
| Runtime | Node.js | Easy async handling, good for I/O |
| Framework | Express.js | Simple HTTP server, everyone knows it |
| Job IDs | UUID v4 | Guaranteed unique, no DB needed |
| Queue | JavaScript Array | Simple, in-memory, FIFO with shift/push |
| Worker Store | JavaScript Array | Easy to iterate and search |
| Timing | setTimeout | Built-in, good enough for simulation |
| State | Global variables | Simplest approach for POC |

### Why NOT use:
- **Database:** Adds complexity, not needed for demo
- **Redis:** Overkill for in-memory queue
- **Docker:** Just run `node index.js`, don't need containers
- **TypeScript:** Wanted to keep it simple (maybe add later)
- **Testing framework:** Manual testing worked fine

---

## 7. Edge Cases & Failure Handling

### Edge Case 1: More Jobs Than Max Workers

**Scenario:** 10 jobs submitted, MAX_WORKERS = 5

**Handling:**
- First 5 jobs get workers immediately
- Remaining 5 stay in queue
- As workers finish jobs and become idle, they pick up queued jobs
- Eventually all jobs execute

**Code:**
```javascript
if (workers.length < MAX_WORKERS) {
    createWorker();
} else {
    // Jobs wait in queue
    break;
}
```

---

### Edge Case 2: Worker Hangs/Crashes

**Scenario:** Worker gets stuck and stops responding

**Handling:**
- Health checker runs every 10 seconds
- Checks `lastHeartbeat` timestamp
- If > 30 seconds since last update → mark offline
- Job gets re-queued (TODO: not fully implemented yet)

**Code:**
```javascript
if (timeSinceHeartbeat > HEARTBEAT_TIMEOUT) {
    worker.state = 'offline';
    if (worker.currentJob) {
        // Re-queue job (needs implementation)
    }
}
```

**Limitation:** Currently job might be lost if worker dies. Could improve by actually re-queueing.

---

### Edge Case 3: Zero Jobs in Queue

**Scenario:** No jobs to process

**Handling:**
- Scheduler checks queue first thing
- If empty, just returns
- No workers created unnecessarily

**Code:**
```javascript
if (isQueueEmpty()) {
    console.log('No jobs in queue');
    break;
}
```

---

### Edge Case 4: Invalid Job Input

**Scenario:** Client sends bad data

**Handling:**
- Validation in API endpoint
- Check for missing fields
- Check for negative/zero duration
- Return 400 error with message

**Code:**
```javascript
if (!task || !duration) {
    return res.status(400).json({ error: 'Missing task or duration' });
}
if (duration <= 0) {
    return res.status(400).json({ error: 'Duration must be positive' });
}
```

---

### Edge Case 5: Worker Dies During Boot

**Scenario:** Worker marked offline before boot completes

**Handling:**
- Boot timer checks state before transitioning
- `if (worker.state === 'booting')` only then → idle
- If already offline, state stays offline
- Scheduler triggered to try again

**Code:**
```javascript
setTimeout(() => {
    if (worker.state === 'booting') {  // Check first!
        changeWorkerState(worker, 'idle');
    }
}, BOOT_TIME);
```

---

### Edge Case 6: Concurrent API Requests

**Scenario:** 100 requests hit /job endpoint simultaneously

**Handling:**
- Express handles requests in sequence (event loop)
- Each request adds job to queue atomically
- Scheduler might run multiple times but safely
- No jobs lost, no duplicates

**Result:** All jobs queued successfully, processed in order.

---



---

## 8. Testing Approach

### Manual Testing Done:

**Test 1: Single Job**
```bash
curl -X POST http://localhost:3000/job \
  -H "Content-Type: application/json" \
  -d '{"task": "test", "duration": 3}'
```
✓ Passed - Job queued, worker created, executed

**Test 2: 5 Concurrent Jobs**
```bash
for i in {1..5}; do
    curl -X POST http://localhost:3000/job \
      -d "{\"task\": \"job$i\", \"duration\": 5}" &
done
```
✓ Passed - All 5 workers created, all jobs executed

**Test 3: Exceeding Max Workers**
```bash
# Submit 10 jobs, MAX_WORKERS=5
```
✓ Passed - 5 executed first, 5 queued and executed after

**Test 4: Health Check**
- Manually stopped updating heartbeat
✓ Passed - Worker marked offline after 30s

---


## 9. Conclusion

This project demonstrates the core concepts of job scheduling:
- Queue management
- Dynamic worker allocation
- State machines
- Event-driven architecture
- Failure detection

It's not production-ready but shows the fundamental logic that real systems use. 

Total lines of code: ~300
Time spent: idk like  4-5 hrs (i studied Github AActions as well lol)
Bugs fixed: too many to count hehe

---

## References

- Node.js Event Loop: https://nodejs.org/en/docs/guides/event-loop-timers-and-nexttick/
- Express.js Docs: https://expressjs.com/
- Job Scheduling Patterns: just googled stuff honestly

---

**Questions?** Check the README or just read the code, it's pretty self-explanatory.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::error::{EarError, EarResult};

static GLOBAL_JOB_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct JobId(u64);

impl JobId {
    pub const fn new(raw: u64) -> Self {
        Self(raw)
    }

    pub fn next_monotonic() -> Self {
        Self(GLOBAL_JOB_COUNTER.fetch_add(1, Ordering::Relaxed))
    }

    pub const fn as_u64(self) -> u64 {
        self.0
    }
}

#[derive(Debug)]
pub struct JobIdGenerator {
    next: AtomicU64,
}

impl JobIdGenerator {
    pub const fn new(start: u64) -> Self {
        Self {
            next: AtomicU64::new(start),
        }
    }

    pub fn next_id(&self) -> JobId {
        JobId(self.next.fetch_add(1, Ordering::Relaxed))
    }
}

impl Default for JobIdGenerator {
    fn default() -> Self {
        Self::new(1)
    }
}

#[derive(Debug, Clone)]
pub struct CancellationToken {
    job_id: JobId,
    flag: Arc<AtomicBool>,
}

impl CancellationToken {
    pub fn new(job_id: JobId) -> Self {
        Self {
            job_id,
            flag: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn new_next() -> Self {
        Self::new(JobId::next_monotonic())
    }

    pub fn with_shared_flag(job_id: JobId, flag: Arc<AtomicBool>) -> Self {
        Self { job_id, flag }
    }

    pub fn cancel(&self) {
        self.flag.store(true, Ordering::Release);
    }

    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::Acquire)
    }

    pub const fn job_id(&self) -> JobId {
        self.job_id
    }

    pub fn shared_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.flag)
    }

    pub fn check(&self) -> EarResult<()> {
        if self.is_cancelled() {
            return Err(EarError::Cancelled {
                job_id: self.job_id.as_u64(),
            });
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn job_id_generator_is_strictly_monotonic() {
        let gen = JobIdGenerator::default();
        let a = gen.next_id();
        let b = gen.next_id();
        let c = gen.next_id();
        assert!(a < b);
        assert!(b < c);
        assert_eq!(a.as_u64(), 1);
        assert_eq!(c.as_u64(), 3);
    }

    #[test]
    fn cancellation_token_propagates_across_clones() -> EarResult<()> {
        let token = CancellationToken::new(JobId::new(42));
        let worker_view = token.clone();
        assert!(!worker_view.is_cancelled());
        worker_view.check()?;
        token.cancel();
        assert!(worker_view.is_cancelled());
        assert_eq!(worker_view.check(), Err(EarError::Cancelled { job_id: 42 }));
        Ok(())
    }
}

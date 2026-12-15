#![forbid(unsafe_code)]

pub mod crate_dag;
pub mod file_lines;
pub mod loop_depth;
pub mod runner;
pub mod violation;
pub mod zero_comments;

pub use violation::{CheckReport, CheckViolation};

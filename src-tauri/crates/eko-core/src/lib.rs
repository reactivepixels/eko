//! EKO's audio core: decode, output, DSP, and metadata — with no UI dependency.

pub mod biquad;
pub mod catalog;
#[cfg(target_os = "macos")]
pub mod coreaudio;
pub mod engine;
pub mod eq_presets;
pub mod metadata;
pub mod offline;
pub mod param_eq;
pub mod player;
pub mod queue;
pub mod signal_path;

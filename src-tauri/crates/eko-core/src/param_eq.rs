//! Parametric EQ types, AutoEQ parser, and the DSP state snapshot extension
//! that the audio callback reads via the triple-buffer.
//!
//! `engine.rs` calls into this module for the parametric EQ path.

use crate::biquad::Biquad;

/// Maximum number of parametric EQ bands. Sized to handle the largest typical AutoEQ
/// profile (up to 15 filters) with room to spare.
pub const MAX_PARAM_BANDS: usize = 20;

/// Filter type for one parametric EQ band, following AutoEQ / miniDSP conventions.
#[derive(Clone, Copy, Default, serde::Serialize, serde::Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ParamBandType {
    #[default]
    Peaking,
    LowShelf,
    HighShelf,
    LowPass,
    HighPass,
    Notch,
}

/// One parametric EQ band. `gain_db` is ignored for `LowPass`, `HighPass`, and `Notch`.
#[derive(Clone, Copy, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParamBand {
    pub filter_type: ParamBandType,
    /// Centre / corner frequency in Hz.
    pub freq: f32,
    /// Gain in dB (peaking / shelf only). Ignored for LP/HP/notch.
    pub gain_db: f32,
    /// Quality factor (bandwidth). 0.707 = Butterworth; 1.0 = broad bell.
    pub q: f32,
    /// Whether this band is active. Inactive bands act as pass-through.
    pub enabled: bool,
}

impl ParamBand {
    /// True when this band has a non-trivial effect on the signal (i.e. it would
    /// colour the sound if included in the cascade).
    pub fn is_active(&self) -> bool {
        if !self.enabled {
            return false;
        }
        match self.filter_type {
            ParamBandType::Peaking => self.gain_db != 0.0,
            ParamBandType::LowShelf | ParamBandType::HighShelf => self.gain_db != 0.0,
            // LP/HP/Notch always affect the signal — any non-trivial cutoff colours it.
            ParamBandType::LowPass | ParamBandType::HighPass | ParamBandType::Notch => true,
        }
    }

    /// Build the biquad coefficients for this band at sample rate `fs`.
    pub fn coeffs(&self, fs: f32) -> Biquad {
        let q = self.q.max(0.01); // guard divide-by-zero
        let freq = self.freq.clamp(1.0, fs / 2.0 - 1.0);
        match self.filter_type {
            ParamBandType::Peaking => Biquad::peaking(freq, q, self.gain_db, fs),
            ParamBandType::LowShelf => Biquad::low_shelf(freq, q, self.gain_db, fs),
            ParamBandType::HighShelf => Biquad::high_shelf(freq, q, self.gain_db, fs),
            ParamBandType::LowPass => Biquad::low_pass(freq, q, fs),
            ParamBandType::HighPass => Biquad::high_pass(freq, q, fs),
            ParamBandType::Notch => Biquad::notch(freq, q, fs),
        }
    }
}

/// Snapshot of the parametric EQ written by `engine_set_param_eq` and read by the cpal
/// callback. Cloned at the start of the DSP path.
#[derive(Clone)]
pub struct ParamEqParams {
    /// Master enable. When `false`, the cascade is bypassed entirely regardless of bands.
    pub enabled: bool,
    /// Global pre-amplifier gain in dB, applied before the biquad cascade.
    pub preamp: f32,
    /// Up to [`MAX_PARAM_BANDS`] configurable filter bands.
    pub bands: [Option<ParamBand>; MAX_PARAM_BANDS],
    /// Number of populated band slots (bands[0..count] are valid).
    pub count: usize,
}

impl Default for ParamEqParams {
    fn default() -> Self {
        ParamEqParams {
            enabled: false, // parametric EQ is OFF by default; graphic EQ is the default mode
            preamp: 0.0,
            bands: [None; MAX_PARAM_BANDS],
            count: 0,
        }
    }
}

impl ParamEqParams {
    /// True when the parametric EQ is doing something that colours the signal.
    pub fn active(&self) -> bool {
        if !self.enabled {
            return false;
        }
        if self.preamp != 0.0 {
            return true;
        }
        self.bands[..self.count]
            .iter()
            .any(|b| b.map(|b| b.is_active()).unwrap_or(false))
    }

    /// Build the biquad coefficient array for the active bands at sample rate `fs`.
    /// Returns a stack-allocated array of Biquad — zero heap allocation.
    pub fn build_coeffs(&self, fs: f32) -> ([Biquad; MAX_PARAM_BANDS], usize) {
        let mut out = [Biquad::default(); MAX_PARAM_BANDS];
        let mut n = 0usize;
        for b in self.bands[..self.count].iter().flatten() {
            if b.is_active() {
                out[n] = b.coeffs(fs);
                n += 1;
            }
        }
        (out, n)
    }
}

// ── AutoEQ parser ─────────────────────────────────────────────────────────────

/// Parse a standard AutoEQ `ParametricEQ.txt` text into a [`Vec<ParamBand>`] and a
/// preamp value (dB). Returns `Err` with a human-readable message on parse failure.
pub fn parse_autoeq(text: &str) -> Result<(f32, Vec<ParamBand>), String> {
    let mut preamp = 0.0f32;
    let mut bands: Vec<ParamBand> = Vec::new();

    for line in text.lines() {
        let line = line.trim();
        let upper = line.to_uppercase();

        if upper.starts_with("PREAMP:") {
            let rest = &line[7..].trim_start();
            let num: f32 = rest
                .split_whitespace()
                .next()
                .ok_or("Preamp line has no value")?
                .parse()
                .map_err(|e| format!("Preamp parse error: {e}"))?;
            preamp = num;
            continue;
        }

        if upper.starts_with("FILTER") {
            if upper.contains(": OFF ") || upper.ends_with(": OFF") {
                continue;
            }

            let tokens: Vec<&str> = line.split_whitespace().collect();
            if tokens.len() < 10 {
                continue;
            }

            let type_code = tokens.get(3).map(|s| s.to_uppercase()).unwrap_or_default();
            let filter_type = match type_code.as_str() {
                "PK" | "PKG" => ParamBandType::Peaking,
                "LS" | "LSC" => ParamBandType::LowShelf,
                "HS" | "HSC" => ParamBandType::HighShelf,
                "LP" | "LPF" => ParamBandType::LowPass,
                "HP" | "HPF" => ParamBandType::HighPass,
                "NO" | "NOTCH" => ParamBandType::Notch,
                _ => continue,
            };

            let fc_pos = tokens.iter().position(|t| t.to_uppercase() == "FC");
            let freq: f32 = fc_pos
                .and_then(|i| tokens.get(i + 1))
                .ok_or_else(|| format!("Filter line missing Fc: {line}"))?
                .parse()
                .map_err(|e| format!("Fc parse error on line '{line}': {e}"))?;

            let gain_pos = tokens.iter().position(|t| t.to_uppercase() == "GAIN");
            let gain_db: f32 = match gain_pos.and_then(|i| tokens.get(i + 1)) {
                Some(s) => s.parse().map_err(|e| format!("Gain parse error: {e}"))?,
                None => 0.0,
            };

            let q_pos = tokens.iter().position(|t| t.to_uppercase() == "Q");
            let q: f32 = match q_pos.and_then(|i| tokens.get(i + 1)) {
                Some(s) => s.parse().map_err(|e| format!("Q parse error: {e}"))?,
                None => 0.707,
            };

            bands.push(ParamBand {
                filter_type,
                freq,
                gain_db,
                q,
                enabled: true,
            });

            if bands.len() >= MAX_PARAM_BANDS {
                break;
            }
        }
    }

    Ok((preamp, bands))
}

// ── Unit tests ────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn autoeq_parses_preamp() {
        let txt = "Preamp: -6.1 dB\nFilter 1: OFF PK Fc 105 Hz Gain -2.0 dB Q 0.70\n";
        let (preamp, bands) = parse_autoeq(txt).unwrap();
        assert!((preamp - (-6.1)).abs() < 1e-4, "preamp={preamp}");
        assert!(bands.is_empty(), "OFF filter should be skipped");
    }

    #[test]
    fn autoeq_parses_typical_profile() {
        let txt = "\
Preamp: -7.0 dB
Filter 1: ON PK Fc 32 Hz Gain 7.0 dB Q 1.41
Filter 2: ON LS Fc 105 Hz Gain 4.0 dB Q 0.70
Filter 3: ON HS Fc 10000 Hz Gain -3.0 dB Q 0.70
Filter 4: ON LP Fc 20000 Hz Gain 0.0 dB Q 0.707
Filter 5: ON HP Fc 20 Hz Gain 0.0 dB Q 0.707
Filter 6: ON NO Fc 3000 Hz Gain 0.0 dB Q 5.0
Filter 7: OFF PK Fc 1000 Hz Gain 1.0 dB Q 1.0
";
        let (preamp, bands) = parse_autoeq(txt).unwrap();
        assert!((preamp - (-7.0)).abs() < 1e-4);
        assert_eq!(
            bands.len(),
            6,
            "6 active bands expected, got {}",
            bands.len()
        );

        assert!(matches!(bands[0].filter_type, ParamBandType::Peaking));
        assert!((bands[0].freq - 32.0).abs() < 0.1);
        assert!((bands[0].gain_db - 7.0).abs() < 0.1);
        assert!((bands[0].q - 1.41).abs() < 0.01);

        assert!(matches!(bands[1].filter_type, ParamBandType::LowShelf));
        assert!(matches!(bands[2].filter_type, ParamBandType::HighShelf));
        assert!(matches!(bands[3].filter_type, ParamBandType::LowPass));
        assert!(matches!(bands[4].filter_type, ParamBandType::HighPass));
        assert!(matches!(bands[5].filter_type, ParamBandType::Notch));
    }

    #[test]
    fn autoeq_empty_text_gives_zero_preamp_no_bands() {
        let (preamp, bands) = parse_autoeq("").unwrap();
        assert_eq!(preamp, 0.0);
        assert!(bands.is_empty());
    }

    #[test]
    fn autoeq_lsc_hsc_aliases_parse() {
        let txt = "Preamp: 0.0 dB\nFilter 1: ON LSC Fc 200 Hz Gain 3.0 dB Q 0.707\nFilter 2: ON HSC Fc 8000 Hz Gain -2.0 dB Q 0.707\n";
        let (_, bands) = parse_autoeq(txt).unwrap();
        assert_eq!(bands.len(), 2);
        assert!(matches!(bands[0].filter_type, ParamBandType::LowShelf));
        assert!(matches!(bands[1].filter_type, ParamBandType::HighShelf));
    }

    #[test]
    fn param_eq_inactive_when_disabled() {
        let mut peq = ParamEqParams {
            enabled: false,
            ..Default::default()
        };
        peq.bands[0] = Some(ParamBand {
            filter_type: ParamBandType::Peaking,
            freq: 1000.0,
            gain_db: 6.0,
            q: 1.0,
            enabled: true,
        });
        peq.count = 1;
        assert!(!peq.active(), "disabled parametric EQ must not be active");
    }

    #[test]
    fn param_eq_flat_peaking_0db_not_active() {
        let mut peq = ParamEqParams {
            enabled: true,
            ..Default::default()
        };
        peq.bands[0] = Some(ParamBand {
            filter_type: ParamBandType::Peaking,
            freq: 1000.0,
            gain_db: 0.0,
            q: 1.0,
            enabled: true,
        });
        peq.count = 1;
        assert!(!peq.active());
    }

    #[test]
    fn param_eq_active_when_non_flat_band() {
        let mut peq = ParamEqParams {
            enabled: true,
            ..Default::default()
        };
        peq.bands[0] = Some(ParamBand {
            filter_type: ParamBandType::Peaking,
            freq: 1000.0,
            gain_db: 3.0,
            q: 1.0,
            enabled: true,
        });
        peq.count = 1;
        assert!(peq.active());
    }
}

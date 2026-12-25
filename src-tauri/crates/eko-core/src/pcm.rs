//! A session's decoded audio, kept in fixed-size blocks.
//!
//! The engine addresses audio by absolute sample position: 0 is the first sample the
//! session ever decoded, and positions never shift. A gapless session can run for hours,
//! so items that have finished playing are released from the front while everything after
//! them keeps its position.
//!
//! Blocks rather than one `Vec`, because the audio callback takes the same lock. Growing or
//! trimming one long `Vec` moves hundreds of megabytes while the callback waits. Adding or
//! removing a block moves nothing.

use std::collections::VecDeque;

use memmap2::MmapMut;

/// Samples per block: 1 MiB, about three seconds of 44.1 kHz stereo. Tests use a small one,
/// to cross more edges with less audio.
const BLOCK: usize = if cfg!(test) { 1 << 12 } else { 1 << 18 };

/// One block's memory, taken straight from the system. The allocator would keep a freed
/// block for later, so finished songs would stay counted against EKO after playback stops.
/// Dropping one of these gives the memory back.
pub(crate) struct Block(MmapMut);

impl Block {
    fn new() -> Block {
        Block(MmapMut::map_anon(BLOCK * size_of::<f32>()).expect("memory for decoded audio"))
    }

    fn samples(&self) -> &[f32] {
        bytemuck::cast_slice(&self.0)
    }

    fn samples_mut(&mut self) -> &mut [f32] {
        bytemuck::cast_slice_mut(&mut self.0)
    }
}

#[derive(Default)]
pub(crate) struct Pcm {
    /// Every block is full except the last, which is filled up to `end`.
    blocks: VecDeque<Block>,
    /// Absolute position of the first sample in `blocks`. Always a multiple of `BLOCK`.
    base: usize,
    /// Absolute position just past the last decoded sample.
    end: usize,
}

impl Pcm {
    /// Absolute position just past the last decoded sample.
    pub(crate) fn end(&self) -> usize {
        self.end
    }

    /// Absolute position of the oldest sample still held.
    #[cfg(test)]
    pub(crate) fn start(&self) -> usize {
        self.base
    }

    /// Append decoded audio.
    pub(crate) fn extend(&mut self, mut data: &[f32]) {
        while !data.is_empty() {
            let used = self.end % BLOCK;
            if used == 0 {
                self.blocks.push_back(Block::new());
            }
            let (now, later) = data.split_at(data.len().min(BLOCK - used));
            if let Some(last) = self.blocks.back_mut() {
                last.samples_mut()[used..used + now.len()].copy_from_slice(now);
            }
            self.end += now.len();
            data = later;
        }
    }

    /// The held samples from `at` to the end of its block. Empty if `at` is not held.
    #[inline]
    fn run(&self, at: usize) -> &[f32] {
        if at < self.base || at >= self.end {
            return &[];
        }
        let i = at - self.base;
        let Some(block) = self.blocks.get(i / BLOCK) else {
            return &[];
        };
        let from = i % BLOCK;
        &block.samples()[from..BLOCK.min(from + (self.end - at))]
    }

    /// The sample at `at`, or silence if it is not held. Never panics: the audio callback
    /// calls it.
    #[inline]
    pub(crate) fn sample(&self, at: usize) -> f32 {
        self.run(at).first().copied().unwrap_or(0.0)
    }

    /// Copy the samples from `at` into `out`, unchanged. Anything not held is silence.
    #[inline]
    pub(crate) fn copy_to(&self, mut at: usize, mut out: &mut [f32]) {
        while !out.is_empty() {
            let run = self.run(at);
            if run.is_empty() {
                out.fill(0.0);
                return;
            }
            let n = run.len().min(out.len());
            let (now, later) = out.split_at_mut(n);
            now.copy_from_slice(&run[..n]);
            at += n;
            out = later;
        }
    }

    /// Drop everything from `at` on.
    pub(crate) fn truncate(&mut self, at: usize) {
        if at >= self.end {
            return;
        }
        let at = at.max(self.base);
        self.blocks.truncate((at - self.base).div_ceil(BLOCK));
        self.end = at;
    }

    /// Take out every block that ends at or before `at`. The caller drops them after it has
    /// let go of the lock.
    #[must_use = "drop the blocks after releasing the lock"]
    pub(crate) fn release_before(&mut self, at: usize) -> Vec<Block> {
        let n = (at.min(self.end).saturating_sub(self.base) / BLOCK).min(self.blocks.len());
        self.base += n * BLOCK;
        self.blocks.drain(..n).collect()
    }

    /// Take out every block, once the session is over. `end` stays, so positions still read
    /// the same. Nothing may be appended after this.
    #[must_use = "drop the blocks after releasing the lock"]
    pub(crate) fn release_all(&mut self) -> Vec<Block> {
        self.blocks.drain(..).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `n` samples that are all different, so a misplaced one shows.
    fn ramp(from: usize, n: usize) -> Vec<f32> {
        (from..from + n).map(|i| i as f32).collect()
    }

    /// Filled the way the decoder does it: uneven pieces that ignore block edges.
    fn filled(n: usize) -> Pcm {
        let mut pcm = Pcm::default();
        let mut at = 0;
        while at < n {
            let piece = 73_728.min(n - at);
            pcm.extend(&ramp(at, piece));
            at += piece;
        }
        pcm
    }

    #[test]
    fn audio_reads_back_bit_for_bit_across_block_edges() {
        let n = BLOCK * 2 + 1_001;
        let pcm = filled(n);
        assert_eq!(pcm.end(), n);
        let mut out = vec![0.0f32; n];
        // Six channels never divide a block evenly, so frames straddle the edges.
        for (i, frame) in out.chunks_mut(6).enumerate() {
            pcm.copy_to(i * 6, frame);
        }
        assert!(out
            .iter()
            .zip(ramp(0, n))
            .all(|(a, b)| a.to_bits() == b.to_bits()));
    }

    #[test]
    fn releasing_the_front_moves_nothing_else() {
        let mut pcm = filled(BLOCK * 3 + 10);
        let at = BLOCK * 2 + 5;
        assert_eq!(pcm.release_before(at).len(), 2);
        assert_eq!((pcm.start(), pcm.end()), (BLOCK * 2, BLOCK * 3 + 10));
        assert_eq!(pcm.sample(at), at as f32);
        assert_eq!(pcm.sample(BLOCK * 3 + 9), (BLOCK * 3 + 9) as f32);
        // Released, and past the end: silence, not a panic.
        assert_eq!(pcm.sample(0), 0.0);
        assert_eq!(pcm.sample(BLOCK * 3 + 10), 0.0);
        // And the decoder carries on where it was.
        pcm.extend(&ramp(BLOCK * 3 + 10, BLOCK));
        assert_eq!(pcm.sample(BLOCK * 4 + 9), (BLOCK * 4 + 9) as f32);
    }

    #[test]
    fn nothing_past_the_end_is_released() {
        // A resumed session's playhead starts ahead of the decoder.
        let mut pcm = filled(BLOCK + 10);
        assert_eq!(pcm.release_before(BLOCK * 9).len(), 1);
        pcm.extend(&ramp(BLOCK + 10, 10));
        assert_eq!(pcm.sample(BLOCK + 19), (BLOCK + 19) as f32);
    }

    #[test]
    fn a_cut_can_land_anywhere_and_be_built_on() {
        for at in [0, 7, BLOCK - 1, BLOCK, BLOCK + 1, BLOCK * 2] {
            let mut pcm = filled(BLOCK * 2 + 10);
            pcm.truncate(at);
            assert_eq!(pcm.end(), at);
            assert_eq!(pcm.sample(at), 0.0);
            pcm.extend(&ramp(at, BLOCK + 3));
            assert_eq!(pcm.end(), at + BLOCK + 3);
            for i in [0, at, at + BLOCK + 2] {
                assert_eq!(pcm.sample(i), i as f32, "cut at {at}, sample {i}");
            }
        }
    }

    #[test]
    fn a_cut_after_a_release_keeps_positions() {
        let mut pcm = filled(BLOCK * 3);
        drop(pcm.release_before(BLOCK));
        pcm.truncate(BLOCK * 2 + 4);
        assert_eq!((pcm.start(), pcm.end()), (BLOCK, BLOCK * 2 + 4));
        assert_eq!(pcm.sample(BLOCK * 2 + 3), (BLOCK * 2 + 3) as f32);
    }

    #[test]
    fn a_finished_session_holds_nothing_and_still_knows_its_length() {
        let mut pcm = filled(BLOCK + 10);
        assert_eq!(pcm.release_all().len(), 2);
        assert_eq!(pcm.end(), BLOCK + 10);
        assert_eq!(pcm.sample(5), 0.0);
    }
}

use crate::error::{EarError, EarResult};

#[derive(Debug, Default)]
pub struct ScratchArena {
    f32_pool: Vec<f32>,
    f64_pool: Vec<f64>,
    byte_pool: Vec<u8>,
}

impl ScratchArena {
    pub fn with_capacity(f32_len: usize, f64_len: usize, byte_len: usize) -> Self {
        Self {
            f32_pool: vec![0.0_f32; f32_len],
            f64_pool: vec![0.0_f64; f64_len],
            byte_pool: vec![0_u8; byte_len],
        }
    }

    pub fn ensure_f32_len(&mut self, len: usize) {
        if self.f32_pool.len() < len {
            self.f32_pool.resize(len, 0.0);
        }
    }

    pub fn ensure_f64_len(&mut self, len: usize) {
        if self.f64_pool.len() < len {
            self.f64_pool.resize(len, 0.0);
        }
    }

    pub fn ensure_byte_len(&mut self, len: usize) {
        if self.byte_pool.len() < len {
            self.byte_pool.resize(len, 0);
        }
    }

    pub fn f32_capacity(&self) -> usize {
        self.f32_pool.len()
    }

    pub fn f64_capacity(&self) -> usize {
        self.f64_pool.len()
    }

    pub fn byte_capacity(&self) -> usize {
        self.byte_pool.len()
    }

    pub fn total_allocated_bytes(&self) -> usize {
        self.f32_pool.capacity() * core::mem::size_of::<f32>()
            + self.f64_pool.capacity() * core::mem::size_of::<f64>()
            + self.byte_pool.capacity()
    }

    pub fn f32_cursor(&mut self) -> F32ScratchCursor<'_> {
        F32ScratchCursor {
            remaining: &mut self.f32_pool,
        }
    }

    pub fn f64_cursor(&mut self) -> F64ScratchCursor<'_> {
        F64ScratchCursor {
            remaining: &mut self.f64_pool,
        }
    }

    pub fn byte_slice_mut(&mut self, len: usize) -> EarResult<&mut [u8]> {
        if len > self.byte_pool.len() {
            return Err(EarError::CapacityExceeded {
                requested: len,
                capacity: self.byte_pool.len(),
            });
        }
        let slice = &mut self.byte_pool[..len];
        slice.fill(0);
        Ok(slice)
    }

    pub fn zero_all(&mut self) {
        self.f32_pool.fill(0.0);
        self.f64_pool.fill(0.0);
        self.byte_pool.fill(0);
    }
}

pub struct F32ScratchCursor<'a> {
    remaining: &'a mut [f32],
}

impl<'a> F32ScratchCursor<'a> {
    pub fn remaining_len(&self) -> usize {
        self.remaining.len()
    }

    pub fn take_uninitialized_reuse(&mut self, len: usize) -> EarResult<&'a mut [f32]> {
        if len > self.remaining.len() {
            return Err(EarError::CapacityExceeded {
                requested: len,
                capacity: self.remaining.len(),
            });
        }
        let backing = core::mem::take(&mut self.remaining);
        let (head, tail) = backing.split_at_mut(len);
        self.remaining = tail;
        Ok(head)
    }

    pub fn take_zeroed(&mut self, len: usize) -> EarResult<&'a mut [f32]> {
        let slice = self.take_uninitialized_reuse(len)?;
        slice.fill(0.0);
        Ok(slice)
    }
}

pub struct F64ScratchCursor<'a> {
    remaining: &'a mut [f64],
}

impl<'a> F64ScratchCursor<'a> {
    pub fn remaining_len(&self) -> usize {
        self.remaining.len()
    }

    pub fn take_uninitialized_reuse(&mut self, len: usize) -> EarResult<&'a mut [f64]> {
        if len > self.remaining.len() {
            return Err(EarError::CapacityExceeded {
                requested: len,
                capacity: self.remaining.len(),
            });
        }
        let backing = core::mem::take(&mut self.remaining);
        let (head, tail) = backing.split_at_mut(len);
        self.remaining = tail;
        Ok(head)
    }

    pub fn take_zeroed(&mut self, len: usize) -> EarResult<&'a mut [f64]> {
        let slice = self.take_uninitialized_reuse(len)?;
        slice.fill(0.0);
        Ok(slice)
    }
}

#[derive(Debug, Clone)]
pub struct ChunkRingBuffer {
    storage: Vec<f32>,
    read_pos: usize,
    len: usize,
}

impl ChunkRingBuffer {
    pub fn new(capacity: usize) -> EarResult<Self> {
        if capacity == 0 {
            return Err(EarError::InvalidRange {
                field: "ring_capacity",
                detail: "capacity must be greater than zero".to_string(),
            });
        }
        Ok(Self {
            storage: vec![0.0_f32; capacity],
            read_pos: 0,
            len: 0,
        })
    }

    pub fn capacity(&self) -> usize {
        self.storage.len()
    }

    pub const fn len(&self) -> usize {
        self.len
    }

    pub const fn is_empty(&self) -> bool {
        self.len == 0
    }

    pub fn available_space(&self) -> usize {
        self.capacity() - self.len
    }

    pub fn clear(&mut self) {
        self.read_pos = 0;
        self.len = 0;
    }

    pub fn push_slice(&mut self, samples: &[f32]) -> EarResult<()> {
        if samples.len() > self.available_space() {
            return Err(EarError::CapacityExceeded {
                requested: samples.len(),
                capacity: self.available_space(),
            });
        }
        let cap = self.capacity();
        let write_pos = (self.read_pos + self.len) % cap;
        let first_len = samples.len().min(cap - write_pos);
        self.storage[write_pos..write_pos + first_len].copy_from_slice(&samples[..first_len]);
        let remainder = samples.len() - first_len;
        if remainder > 0 {
            self.storage[..remainder].copy_from_slice(&samples[first_len..]);
        }
        self.len += samples.len();
        Ok(())
    }

    pub fn peek_into(&self, dst: &mut [f32]) -> EarResult<()> {
        if dst.len() > self.len {
            return Err(EarError::InsufficientSamples {
                requested: dst.len(),
                available: self.len,
            });
        }
        let cap = self.capacity();
        let first_len = dst.len().min(cap - self.read_pos);
        dst[..first_len].copy_from_slice(&self.storage[self.read_pos..self.read_pos + first_len]);
        let remainder = dst.len() - first_len;
        if remainder > 0 {
            dst[first_len..].copy_from_slice(&self.storage[..remainder]);
        }
        Ok(())
    }

    pub fn discard(&mut self, count: usize) -> EarResult<()> {
        if count > self.len {
            return Err(EarError::InsufficientSamples {
                requested: count,
                available: self.len,
            });
        }
        let cap = self.capacity();
        self.read_pos = (self.read_pos + count) % cap;
        self.len -= count;
        Ok(())
    }

    pub fn pop_into(&mut self, dst: &mut [f32]) -> EarResult<()> {
        self.peek_into(dst)?;
        self.discard(dst.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scratch_arena_reuses_memory_without_reallocating() -> EarResult<()> {
        let mut arena = ScratchArena::with_capacity(16, 8, 32);
        let initial_bytes = arena.total_allocated_bytes();
        for pass in 0..4 {
            let mut cursor = arena.f32_cursor();
            let a = cursor.take_zeroed(8)?;
            let b = cursor.take_zeroed(8)?;
            assert!(cursor.take_zeroed(1).is_err());
            a[0] = pass as f32;
            b[7] = (pass + 1) as f32;
        }
        assert_eq!(arena.total_allocated_bytes(), initial_bytes);
        Ok(())
    }

    #[test]
    fn chunk_ring_buffer_handles_wraparound_overlap_hop() -> EarResult<()> {
        let mut ring = ChunkRingBuffer::new(8)?;
        ring.push_slice(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0])?;
        let mut frame = [0.0_f32; 4];
        ring.peek_into(&mut frame)?;
        assert_eq!(frame, [1.0, 2.0, 3.0, 4.0]);
        ring.discard(2)?;
        ring.push_slice(&[7.0, 8.0, 9.0, 10.0])?;
        ring.peek_into(&mut frame)?;
        assert_eq!(frame, [3.0, 4.0, 5.0, 6.0]);
        ring.discard(4)?;
        ring.pop_into(&mut frame)?;
        assert_eq!(frame, [7.0, 8.0, 9.0, 10.0]);
        assert!(ring.is_empty());
        Ok(())
    }
}

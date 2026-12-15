use std::collections::HashMap;
use std::hash::Hash;

#[derive(Debug, Clone)]
struct CacheEntry<V> {
    value: V,
    weight_bytes: usize,
    last_used_tick: u64,
}

#[derive(Debug)]
pub struct LruTileCache<K, V> {
    max_entries: usize,
    max_bytes: usize,
    current_bytes: usize,
    tick: u64,
    hits: u64,
    misses: u64,
    entries: HashMap<K, CacheEntry<V>>,
}

impl<K, V> LruTileCache<K, V>
where
    K: Eq + Hash + Clone,
{
    pub fn new(max_entries: usize, max_bytes: usize) -> Self {
        Self {
            max_entries: max_entries.max(1),
            max_bytes: max_bytes.max(1),
            current_bytes: 0,
            tick: 0,
            hits: 0,
            misses: 0,
            entries: HashMap::new(),
        }
    }

    pub fn get(&mut self, key: &K) -> Option<&V> {
        self.tick = self.tick.saturating_add(1);
        let next_tick = self.tick;
        match self.entries.get_mut(key) {
            Some(entry) => {
                entry.last_used_tick = next_tick;
                self.hits = self.hits.saturating_add(1);
                Some(&entry.value)
            }
            None => {
                self.misses = self.misses.saturating_add(1);
                None
            }
        }
    }

    pub fn insert(&mut self, key: K, value: V, weight_bytes: usize) {
        if weight_bytes > self.max_bytes {
            return;
        }
        if let Some(prev) = self.entries.remove(&key) {
            self.current_bytes = self.current_bytes.saturating_sub(prev.weight_bytes);
        }
        while self.entries.len() >= self.max_entries
            || self.current_bytes.saturating_add(weight_bytes) > self.max_bytes
        {
            if !self.evict_oldest() {
                break;
            }
        }
        self.tick = self.tick.saturating_add(1);
        self.current_bytes = self.current_bytes.saturating_add(weight_bytes);
        self.entries.insert(
            key,
            CacheEntry {
                value,
                weight_bytes,
                last_used_tick: self.tick,
            },
        );
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub const fn current_bytes(&self) -> usize {
        self.current_bytes
    }

    pub const fn hits(&self) -> u64 {
        self.hits
    }

    pub const fn misses(&self) -> u64 {
        self.misses
    }

    fn evict_oldest(&mut self) -> bool {
        let oldest_key = self
            .entries
            .iter()
            .min_by_key(|(_, entry)| entry.last_used_tick)
            .map(|(key, _)| key.clone());
        let Some(key) = oldest_key else {
            return false;
        };
        if let Some(removed) = self.entries.remove(&key) {
            self.current_bytes = self.current_bytes.saturating_sub(removed.weight_bytes);
            return true;
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lru_evicts_least_recently_used_and_bounds_bytes() {
        let mut cache = LruTileCache::new(3, 100);
        cache.insert("a".to_string(), vec![1_u8; 40], 40);
        cache.insert("b".to_string(), vec![2_u8; 40], 40);
        assert!(cache.get(&"a".to_string()).is_some());
        cache.insert("c".to_string(), vec![3_u8; 40], 40);
        assert!(cache.get(&"b".to_string()).is_none());
        assert!(cache.get(&"a".to_string()).is_some());
        assert!(cache.get(&"c".to_string()).is_some());
        assert!(cache.current_bytes() <= 100);
        assert_eq!(cache.hits(), 3);
        assert_eq!(cache.misses(), 1);
    }
}

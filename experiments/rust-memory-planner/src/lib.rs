#![forbid(unsafe_code)]

use std::collections::HashMap;

pub const MAX_ROWS: usize = 65_536;

#[derive(Clone, Copy, Debug)]
pub struct Tab {
    pub group: u32,
    pub last_active_ms: i64,
    pub memory_mib: f64,
    pub eligible: bool,
}

/// Shadow the order computed by Dexerion's memsaver.js after the JS adapter
/// has applied the unchanged eligibility guard and interned process identities.
/// Do not choose a new sleep policy, touch Electron, or mutate a browser tab.
pub fn ordered_groups(tabs: &[Tab]) -> Result<Vec<Vec<usize>>, &'static str> {
    if tabs.len() > MAX_ROWS {
        return Err("too many rows");
    }
    let mut group_at = HashMap::<u32, usize>::new();
    let mut groups: Vec<Vec<usize>> = Vec::new();
    for (i, t) in tabs.iter().enumerate() {
        if !t.memory_mib.is_finite() || t.memory_mib < 0.0 ||
            !(-9_007_199_254_740_991..=9_007_199_254_740_991).contains(&t.last_active_ms) {
            return Err("number outside source-safe domain");
        }
        if !t.eligible {
            continue;
        }
        let at = *group_at.entry(t.group).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[at].push(i);
    }
    for g in &mut groups {
        // Stable ordering preserves original tab order for timestamp ties.
        g.sort_by_key(|&i| tabs[i].last_active_ms);
    }
    // Map insertion order is preserved for otherwise identical groups.
    groups.sort_by(|a, b| {
        let top = tabs[a[0]];
        let bottom = tabs[b[0]];
        bottom.memory_mib.partial_cmp(&top.memory_mib).expect("finite validated numbers")
            .then_with(|| top.last_active_ms.cmp(&bottom.last_active_ms))
    });
    Ok(groups)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn t(group:u32,last_active_ms:i64,memory_mib:f64,eligible:bool)->Tab {
        Tab { group,last_active_ms,memory_mib,eligible }
    }

    #[test]
    fn stable_process_and_member_ties() {
        let a = [t(4, 8, 52., true), t(2, 8, 52., true), t(4, 8, 52., true),
                 t(3, 8, 52., true), t(8, 2, 100., false)];
        assert_eq!(ordered_groups(&a).unwrap(), vec![vec![0,2],vec![1],vec![3]]);
    }

    #[test]
    fn shared_process_uses_oldest_eligible_members_memory() {
        let a = [t(4, 8, 52., true), t(2, 8, 25., true), t(4, 7, 7., true),
                 t(4, 1, 9_900., false)];
        assert_eq!(ordered_groups(&a).unwrap(), vec![vec![1],vec![2,0]]);
    }

    #[test]
    fn more_memory_then_oldest_then_input_order() {
        let a = [t(3, 20, 5., true),t(2, 10, 5., true),t(1, 25, 16., true),
                 t(8, 1, -0.0, true),t(9, 1, 0.0, true)];
        assert_eq!(ordered_groups(&a).unwrap(),vec![vec![2],vec![1],vec![0],vec![3],vec![4]]);
    }

    #[test]
    fn empty_non_finite_and_out_of_domain() {
        assert!(ordered_groups(&[]).unwrap().is_empty());
        for m in [f64::INFINITY,f64::NAN,-1.0] {
            assert!(ordered_groups(&[t(1,1,m,true)]).is_err());
        }
        assert!(ordered_groups(&[t(1,i64::MAX,50.,true)]).is_err());
    }
}

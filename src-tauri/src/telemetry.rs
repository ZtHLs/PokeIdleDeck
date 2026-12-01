use serde::Serialize;
use std::{collections::HashMap, ffi::c_void, mem, thread, time::{Duration, Instant}};
use windows_core::PCWSTR;
use windows_sys::Win32::{
    Foundation::{CloseHandle, FILETIME},
    System::{
        ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX, PROCESS_MEMORY_COUNTERS_EX2},
        Threading::{GetActiveProcessorCount, GetProcessTimes, OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_VM_READ},
    },
};

#[derive(Serialize)]
pub struct Usage {
    cpu_percent: f64,
    ram_mib: u64,
    private_ram_mib: Option<u64>,
    gpu_percent: Option<f64>,
}

fn clock(time: FILETIME) -> u64 {
    (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime)
}

fn process(pid: u32) -> Option<(u64, usize, Option<usize>, Instant)> {
    let moment = Instant::now();
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, 0, pid);
        if handle.is_null() { return None; }
        let (mut created, mut exited, mut kernel, mut user) =
            (mem::zeroed(), mem::zeroed(), mem::zeroed(), mem::zeroed());
        let has_time = GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) != 0;
        let mut memory: PROCESS_MEMORY_COUNTERS_EX2 = mem::zeroed();
        let size = mem::size_of_val(&memory) as u32;
        memory.cb = size;
        let pointer = (&mut memory as *mut PROCESS_MEMORY_COUNTERS_EX2).cast();
        let private = (K32GetProcessMemoryInfo(handle, pointer, size) != 0)
            .then_some(memory.PrivateWorkingSetSize);
        let has_memory = private.is_some() || {
            let size = mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
            memory.cb = size;
            K32GetProcessMemoryInfo(handle, pointer, size) != 0
        };
        CloseHandle(handle);
        (has_time || has_memory).then_some((clock(kernel) + clock(user), memory.WorkingSetSize, private, moment))
    }
}

struct GpuQuery(isize);

#[repr(C)]
struct CounterValue { status: u32, number: f64 }

#[repr(C)]
struct CounterItem { name: *const u16, value: CounterValue }

#[link(name = "pdh")]
extern "system" {
    fn PdhOpenQueryW(source: *const u16, user: usize, query: *mut isize) -> u32;
    fn PdhAddEnglishCounterW(query: isize, path: *const u16, user: usize, counter: *mut isize) -> u32;
    fn PdhCollectQueryData(query: isize) -> u32;
    fn PdhGetFormattedCounterArrayW(
        counter: isize, format: u32, bytes: *mut u32, count: *mut u32, values: *mut c_void,
    ) -> u32;
    fn PdhCloseQuery(query: isize) -> u32;
}

impl Drop for GpuQuery {
    fn drop(&mut self) { unsafe { PdhCloseQuery(self.0); } }
}

impl GpuQuery {
    fn start() -> Option<(Self, isize)> {
        let mut query = 0;
        if unsafe { PdhOpenQueryW(std::ptr::null(), 0, &mut query) } != 0 { return None; }
        let query = Self(query);
        let path: Vec<u16> = "\\GPU Engine(*)\\Utilization Percentage".encode_utf16().chain([0]).collect();
        let mut counter = 0;
        if unsafe { PdhAddEnglishCounterW(query.0, path.as_ptr(), 0, &mut counter) } != 0
            || unsafe { PdhCollectQueryData(query.0) } != 0
        { return None; }
        Some((query, counter))
    }

    fn read(&self, counter: isize) -> Option<Vec<(u32, String, f64)>> {
        if unsafe { PdhCollectQueryData(self.0) } != 0 { return None; }
        let (mut bytes, mut count) = (0u32, 0u32);
        let status = unsafe { PdhGetFormattedCounterArrayW(counter, 0x200, &mut bytes, &mut count, std::ptr::null_mut()) };
        if status == 0 && count == 0 { return Some(Vec::new()); }
        if status != 0x8000_07d2 || bytes == 0 || bytes > 16 * 1024 * 1024 { return None; }
        let mut buffer = vec![0u64; (bytes as usize).div_ceil(mem::size_of::<u64>())];
        let status = unsafe { PdhGetFormattedCounterArrayW(counter, 0x200, &mut bytes, &mut count, buffer.as_mut_ptr().cast()) };
        if status != 0 || count as usize * mem::size_of::<CounterItem>() > bytes as usize { return None; }
        let entries = unsafe { std::slice::from_raw_parts(buffer.as_ptr().cast::<CounterItem>(), count as usize) };
        Some(entries.iter().filter_map(|entry| {
            if entry.value.status > 1 || entry.name.is_null() || !entry.value.number.is_finite() { return None; }
            let name = unsafe { PCWSTR::from_raw(entry.name).to_string().ok()? };
            let (pid, engine) = name.strip_prefix("pid_")?.split_once('_')?;
            Some((pid.parse().ok()?, engine.to_owned(), entry.value.number.max(0.0)))
        }).collect())
    }
}

pub fn measure<const N: usize>(pids: [Vec<u32>; N]) -> [Option<Usage>; N] {
    if pids.iter().all(Vec::is_empty) { return std::array::from_fn(|_| None); }
    let gpu = GpuQuery::start();
    let initial: HashMap<_, _> = pids.iter().flatten().filter_map(|&pid| process(pid).map(|sample| (pid, sample))).collect();
    thread::sleep(Duration::from_millis(400));
    let final_samples: HashMap<_, _> = pids.iter().flatten().filter_map(|&pid| process(pid).map(|sample| (pid, sample))).collect();
    let cpus = unsafe { GetActiveProcessorCount(u16::MAX) }.max(1) as f64;
    let gpu_samples = gpu.and_then(|(query, counter)| query.read(counter));
    pids.map(|account| {
        if account.is_empty() { return None; }
        let mut cpu = 0.0;
        let mut bytes = 0usize;
        let mut private_bytes = Some(0usize);
        for (pid, (time, memory, private, sampled_at)) in &final_samples {
            if !account.contains(pid) { continue; }
            bytes = bytes.saturating_add(*memory);
            private_bytes = private_bytes.zip(*private).map(|(total, sample)| total.saturating_add(sample));
            if let Some((before, _, _, started_at)) = initial.get(pid) {
                let ticks = sampled_at.duration_since(*started_at).as_secs_f64() * 10_000_000.0;
                if ticks > 0.0 { cpu += time.saturating_sub(*before) as f64 / ticks; }
            }
        }
        let gpu_percent = gpu_samples.as_ref().map(|entries| {
            let mut engines: HashMap<&str, f64> = HashMap::new();
            for (pid, engine, percentage) in entries {
                if account.contains(pid) { *engines.entry(engine).or_default() += percentage; }
            }
            engines.into_values().fold(0.0_f64, f64::max).min(100.0)
        });
        Some(Usage { cpu_percent: (cpu * 100.0 / cpus).min(100.0),
            ram_mib: (bytes / (1024 * 1024)) as u64,
            private_ram_mib: private_bytes.map(|bytes| (bytes / (1024 * 1024)) as u64), gpu_percent })
    })
}

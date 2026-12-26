// SPDX-License-Identifier: GPL-3.0-or-later
//! One render per timeline, with a private cancellation context so Cancel never
//! targets an unrelated image edit. The same guard protects final publication.
use super::{worker::Operation, UncertainDocs};
use std::{
    io::{BufRead, BufReader, Read},
    process::{Child, Command, Output, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

static ACTIVE: Mutex<Option<Arc<Job>>> = Mutex::new(None);

#[derive(Default)]
pub(super) struct Job {
    id: String,
    docs: UncertainDocs,
    child: Mutex<Option<Child>>,
    cancelled: std::sync::atomic::AtomicBool,
}

pub(super) struct Registration(pub Arc<Job>);

impl Registration {
    pub fn start(id: String) -> Result<Self, String> {
        let mut active = ACTIVE.lock().map_err(|e| e.to_string())?;
        if active.is_some() || id.is_empty() || id.len() > 80 {
            return Err("Finish the current movie first.".into());
        }
        let job = Arc::new(Job {
            id,
            ..Job::default()
        });
        *active = Some(job.clone());
        Ok(Self(job))
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
}

pub(super) fn cancel(id: Option<&str>) {
    let job = ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if let Some(job) = job.filter(|j| id.is_none_or(|id| id == j.id)) {
        job.cancelled
            .store(true, std::sync::atomic::Ordering::Release);
        job.docs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .operations
            .cancel_all();
        if let Some(child) = job.child.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            let _ = child.kill();
        }
    }
}

fn drain(mut pipe: impl Read) -> Vec<u8> {
    let mut data = Vec::new();
    let _ = pipe.by_ref().take(64 * 1024).read_to_end(&mut data);
    let _ = std::io::copy(&mut pipe, &mut std::io::sink());
    data
}

impl Job {
    pub fn operation(&self) -> Result<Operation, String> {
        let op = Operation::begin(&self.docs, "movie.render").map_err(super::host_error)?;
        self.check()?;
        Ok(op)
    }

    fn check(&self) -> Result<(), String> {
        if self.cancelled.load(std::sync::atomic::Ordering::Acquire) {
            return Err("Movie canceled".into());
        }
        Ok(())
    }

    pub fn run(
        &self,
        cmd: &mut Command,
        timeout: Duration,
        progress: Option<(f64, &dyn Fn(u8))>,
    ) -> Result<Output, String> {
        let mut slot = self.child.lock().map_err(|e| e.to_string())?;
        self.check()?;
        let mut child = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let out = child.stdout.take().unwrap();
        let err = child.stderr.take().unwrap();
        *slot = Some(child);
        drop(slot);

        let (tx, rx) = std::sync::mpsc::channel();
        let duration = progress.map(|p| p.0);
        let stdout = thread::spawn(move || {
            let Some(seconds) = duration else {
                return drain(out);
            };
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                if let Some(us) = line
                    .strip_prefix("out_time_us=")
                    .and_then(|s| s.parse::<u64>().ok())
                {
                    let _ = tx.send((us as f64 / (seconds * 10_000.)).min(99.) as u8);
                }
            }
            Vec::new()
        });
        let stderr = thread::spawn(move || drain(err));
        let start = Instant::now();
        let mut last = 0;
        let result = loop {
            let mut slot = self.child.lock().unwrap_or_else(|e| e.into_inner());
            let child = slot.as_mut().unwrap();
            if start.elapsed() >= timeout {
                break Err(
                    "Movie processing timed out. Try a shorter clip or a local copy.".into(),
                );
            }
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Err(e) => break Err(e.to_string()),
                Ok(None) => {}
            }
            drop(slot);
            if let Some((_, notify)) = progress {
                for pct in rx.try_iter() {
                    if pct > last {
                        notify(pct);
                        last = pct;
                    }
                }
            }
            thread::sleep(Duration::from_millis(75));
        };
        if let Some(mut child) = self.child.lock().unwrap_or_else(|e| e.into_inner()).take() {
            if result.is_err() {
                let _ = child.kill();
            }
            let _ = child.wait();
        }
        let stdout = stdout.join().map_err(|_| "Could not read movie output")?;
        let stderr = stderr
            .join()
            .map_err(|_| "Could not read movie diagnostics")?;
        if let Some((_, notify)) = progress {
            if let Some(pct) = rx.try_iter().max().filter(|pct| *pct > last) {
                notify(pct);
            }
        }
        self.check()?;
        Ok(Output {
            status: result?,
            stdout,
            stderr,
        })
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn timeout_and_cancel_reap_processes_and_release_slot() {
        let reg = Registration::start("first".into()).unwrap();
        let run = || {
            reg.0.run(
                Command::new("/bin/sleep").arg("8"),
                Duration::from_millis(50),
                None,
            )
        };
        assert!(run().unwrap_err().contains("timed out"));
        assert!(reg.0.child.lock().unwrap().is_none());
        let job = reg.0.clone();
        let task = thread::spawn(move || {
            job.run(
                Command::new("/bin/sleep").arg("8"),
                Duration::from_secs(3),
                None,
            )
        });
        for _ in 0..100 {
            if reg.0.child.lock().unwrap().is_some() {
                break;
            }
            thread::sleep(Duration::from_millis(5));
        }
        cancel(Some("stale"));
        assert!(reg.0.check().is_ok());
        cancel(Some("first"));
        assert!(task.join().unwrap().unwrap_err().contains("canceled"));
        assert!(reg.0.child.lock().unwrap().is_none());
        drop(reg);
        assert!(Registration::start("next".into()).is_ok());
    }
}

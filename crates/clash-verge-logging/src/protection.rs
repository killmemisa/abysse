use std::{
    io::{self, Write},
    sync::atomic::{AtomicBool, Ordering},
};

use flexi_logger::DeferredNow;
use log::Record;

pub const MAX_RECORD_BYTES: usize = 16 * 1024;
const TRUNCATED: &[u8] = b" ... [log entry truncated]";
static ENABLED: AtomicBool = AtomicBool::new(true);

pub fn enabled() -> bool {
    ENABLED.load(Ordering::Relaxed)
}

pub fn set_enabled(enabled: bool) {
    ENABLED.store(enabled, Ordering::Relaxed);
}

pub fn rotation_limits(size_kb: u64, count: usize) -> (u64, usize) {
    if enabled() {
        (size_kb.clamp(1, 1024), count.clamp(1, 8))
    } else {
        (size_kb.clamp(1, u64::MAX / 1024), count.max(1))
    }
}

pub fn truncate_line(line: &mut String) {
    if enabled() && line.len() > MAX_RECORD_BYTES {
        let end = line.floor_char_boundary(MAX_RECORD_BYTES - TRUNCATED.len());
        line.truncate(end);
        line.push_str(" ... [log entry truncated]");
    }
}

struct LimitedWriter<'a> {
    output: &'a mut dyn Write,
    remaining: usize,
    truncated: bool,
}

impl Write for LimitedWriter<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let mut end = bytes.len().min(self.remaining);
        // Formatters write UTF-8 strings; never split their last character.
        while end > 0 && end < bytes.len() && bytes[end] & 0xc0 == 0x80 {
            end -= 1;
        }
        self.output.write_all(&bytes[..end])?;
        self.remaining -= end;
        if end < bytes.len() {
            self.truncated = true;
            self.remaining = 0;
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.output.flush()
    }
}

fn format(
    writer: &mut dyn Write,
    now: &mut DeferredNow,
    record: &Record<'_>,
    formatter: flexi_logger::FormatFunction,
) -> io::Result<()> {
    if !enabled() {
        return formatter(writer, now, record);
    }
    let mut bounded = LimitedWriter {
        output: writer,
        remaining: MAX_RECORD_BYTES - TRUNCATED.len(),
        truncated: false,
    };
    formatter(&mut bounded, now, record)?;
    if bounded.truncated {
        bounded.output.write_all(TRUNCATED)?;
    }
    Ok(())
}

pub fn with_level(writer: &mut dyn Write, now: &mut DeferredNow, record: &Record<'_>) -> io::Result<()> {
    format(writer, now, record, tracing_estuary::file_format_with_level)
}

pub fn without_level(writer: &mut dyn Write, now: &mut DeferredNow, record: &Record<'_>) -> io::Result<()> {
    format(writer, now, record, tracing_estuary::file_format_without_level)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oversized_records_are_bounded_and_remain_utf8() {
        let message = "Ошибка🙂".repeat(20_000);
        let mut output = Vec::new();
        without_level(
            &mut output,
            &mut DeferredNow::default(),
            &Record::builder().args(format_args!("{message}")).build(),
        )
        .unwrap();
        assert!(output.len() <= MAX_RECORD_BYTES);
        assert!(std::str::from_utf8(&output).unwrap().ends_with("[log entry truncated]"));
    }

    #[test]
    fn rapid_rotation_and_reopens_keep_a_bounded_history() {
        use flexi_logger::{
            Cleanup, Criterion, FileSpec,
            writers::{FileLogWriter, LogWriter as _},
        };
        let directory = std::env::temp_dir().join(format!("abysse-log-rotation-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        for _ in 0..3 {
            let writer = FileLogWriter::builder(
                FileSpec::default()
                    .directory(&directory)
                    .basename("app")
                    .suppress_timestamp(),
            )
            .format(without_level)
            .append()
            .rotate(Criterion::Size(1024), crate::ROTATE_NAMING, Cleanup::KeepLogFiles(3))
            .cleanup_in_background_thread(false)
            .try_build()
            .unwrap();
            let message = "x".repeat(100_000);
            for _ in 0..30 {
                writer
                    .write(
                        &mut DeferredNow::default(),
                        &Record::builder().args(format_args!("{message}")).build(),
                    )
                    .unwrap();
            }
            writer.flush().unwrap();
        }
        let files: Vec<_> = std::fs::read_dir(&directory)
            .unwrap()
            .map(|entry| entry.unwrap())
            .collect();
        assert!(files.len() <= 4);
        assert!(
            files
                .iter()
                .all(|file| file.metadata().unwrap().len() <= (MAX_RECORD_BYTES + 2) as u64)
        );
        for file in files {
            std::fs::remove_file(file.path()).unwrap();
        }
        std::fs::remove_dir(directory).unwrap();
    }
}

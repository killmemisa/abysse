use super::{create_webdav_backup, write_backup};
use anyhow::Result;
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{Cursor, Read, Seek},
    path::PathBuf,
};
use zip::{CompressionMethod, ZipArchive};

fn fixture_dir() -> Result<PathBuf> {
    let root = std::env::temp_dir().join(format!("abysse-upload-test-{}", nanoid::nanoid!()));
    fs::create_dir(&root)?;
    Ok(root)
}

fn entries(reader: impl Read + Seek) -> Result<BTreeMap<String, String>> {
    let mut archive = ZipArchive::new(reader)?;
    let mut result = BTreeMap::new();
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index)?;
        if !entry.is_dir() {
            assert_eq!(entry.compression(), CompressionMethod::Stored);
        }
        let mut text = String::new();
        entry.read_to_string(&mut text)?;
        assert!(result.insert(entry.name()?.into_owned(), text).is_none());
    }
    Ok(result)
}

#[tokio::test]
async fn memory_and_file_archives_preserve_entries_and_filter_credentials() -> Result<()> {
    let root = fixture_dir()?;
    fs::create_dir(root.join("profiles"))?;
    let files = [
        ("profiles/sample.yaml", "proxies: []\n"),
        ("config.yaml", "mode: rule\n"),
        ("profiles.yaml", "items: []\n"),
        ("dns_config.yaml", "enable: true\n"),
    ];
    for (name, text) in files {
        fs::write(root.join(name), text)?;
    }
    fs::write(
        root.join("verge.yaml"),
        concat!(
            "webdav_url: https://example.invalid\n",
            "webdav_username: fixture-user\n",
            "webdav_password: fixture-password\n",
            "control: keep\n",
        ),
    )?;

    let memory = entries(Cursor::new(create_webdav_backup(&root).await?))?;
    let local = write_backup(File::create_new(root.join("local.zip"))?, &root).await?;
    assert!(memory == entries(local)?, "file and memory ZIP entries differ");
    assert_eq!(memory.len(), files.len() + 2);
    assert!(memory["profiles/"].is_empty());
    for (name, text) in files {
        assert!(memory[name] == text, "unexpected ZIP entry {name}");
    }
    let verge: serde_json::Value = serde_yaml_ng::from_str(&memory["verge.yaml"])?;
    assert!(verge == serde_json::json!({"control": "keep"}), "unexpected archived settings");
    fs::remove_dir_all(root)?;
    Ok(())
}

#[tokio::test]
async fn invalid_verge_yaml_leaves_inputs_and_neighbor_intact() -> Result<()> {
    let root = fixture_dir()?;
    let files = [
        ("config.yaml", "mode: direct\n"),
        ("verge.yaml", "broken: [\n"),
        ("profiles.yaml", "items: []\n"),
        ("neighbor.zip", "existing file"),
    ];
    for (name, text) in files {
        fs::write(root.join(name), text)?;
    }

    let result = create_webdav_backup(&root).await;
    assert!(result.is_err_and(|err| err.is::<serde_yaml_ng::Error>()));
    for (name, text) in files {
        assert!(fs::read_to_string(root.join(name))? == text, "changed input {name}");
    }
    fs::remove_dir_all(root)?;
    Ok(())
}

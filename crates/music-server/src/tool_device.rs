//! Where each studio tool computes: one choice per tool — Auto, the card or the processor — kept in the studio's
//! settings, and the one audio.cpp build that choice becomes for the model the tool runs.

use std::collections::BTreeMap;

use acpp_server::asset::Build;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Device {
    #[default]
    Auto,
    /// The card, whatever its make; the window's device picker names it `cuda`, as the stems' settings always have.
    #[serde(rename = "cuda")]
    Card,
    Cpu,
}

/// Every tool with a device of its own. Stems keep theirs in the separation settings and recognition in the karaoke
/// recogniser's (`runtime`), shown here too.
pub const TOOLS: [&str; 7] = ["stems", "midi", "restore", "recognise", "effects", "foley", "voice"];

/// The choices made in the window, by tool; a tool not in it has never been set.
pub type ToolDevices = BTreeMap<String, Device>;

/// What a tool's device was before a choice replaced it in memory, to put back when the choice cannot be written to disk.
pub enum Previous {
    /// The runtime of the separation or the karaoke recogniser, where stems and recognition keep their device.
    Runtime(crate::lyrics_sync::OnnxFlavour),
    /// The tool's own entry in `ToolDevices`; `None` when it had never been set.
    Own(Option<Device>),
}

/// Puts a tool's own entry back as it was.
pub fn put_back(devices: &mut ToolDevices, tool: &str, previous: Option<Device>) {
    match previous {
        Some(device) => devices.insert(tool.to_owned(), device),
        None => devices.remove(tool),
    };
}

impl Device {
    fn choice(self) -> &'static str {
        match self {
            Device::Auto => "auto",
            Device::Card => "gpu",
            Device::Cpu => "cpu",
        }
    }

    pub fn from_runtime(runtime: crate::lyrics_sync::OnnxFlavour) -> Self {
        match runtime {
            crate::lyrics_sync::OnnxFlavour::Auto => Device::Auto,
            crate::lyrics_sync::OnnxFlavour::Cuda => Device::Card,
            crate::lyrics_sync::OnnxFlavour::Cpu => Device::Cpu,
        }
    }

    pub fn runtime(self) -> crate::lyrics_sync::OnnxFlavour {
        match self {
            Device::Auto => crate::lyrics_sync::OnnxFlavour::Auto,
            Device::Card => crate::lyrics_sync::OnnxFlavour::Cuda,
            Device::Cpu => crate::lyrics_sync::OnnxFlavour::Cpu,
        }
    }
}

/// MuScriptor is not enabled on Vulkan. Metal is a separate backend.
pub fn runs_on_vulkan(tool: &str) -> bool {
    tool != "midi"
}

/// The audio.cpp build a tool computes on for a device.
pub fn build(tool: &str, device: Device) -> anyhow::Result<Build> {
    resolve_build(tool, device, crate::acpp::build_for(device.choice())?)
}

fn resolve_build(tool: &str, device: Device, build: Build) -> anyhow::Result<Build> {
    if build == Build::Vulkan && !runs_on_vulkan(tool) {
        anyhow::ensure!(device != Device::Card, "MIDI transcription does not support Vulkan; choose Auto or the processor");
        return Ok(Build::Cpu);
    }
    Ok(build)
}

/// The name of a build as the window shows it.
pub fn build_name(build: Build) -> &'static str {
    match build {
        Build::Cuda13 => "CUDA 13",
        Build::Cuda12 => "CUDA 12",
        Build::Vulkan => "Vulkan",
        Build::Metal => "Metal",
        Build::Cpu => "cpu",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_device_and_the_runtime_it_was_kept_as_are_the_same_choice() {
        for device in [Device::Auto, Device::Card, Device::Cpu] {
            assert_eq!(Device::from_runtime(device.runtime()), device);
        }
    }

    #[test]
    fn a_choice_that_was_not_kept_leaves_the_entry_as_it_was() {
        let mut devices = ToolDevices::new();
        devices.insert("midi".into(), Device::Cpu);
        let previous = devices.insert("midi".into(), Device::Card);
        put_back(&mut devices, "midi", previous);
        assert_eq!(devices.get("midi"), Some(&Device::Cpu));

        let previous = devices.insert("foley".into(), Device::Card);
        assert_eq!(previous, None);
        put_back(&mut devices, "foley", previous);
        assert!(!devices.contains_key("foley"));
    }

    #[test]
    fn only_the_transcriber_leaves_vulkan_for_the_processor() {
        assert!(!runs_on_vulkan("midi"));
        assert!(TOOLS.iter().filter(|tool| **tool != "midi").all(|tool| runs_on_vulkan(tool)));
        assert_eq!(resolve_build("midi", Device::Auto, Build::Vulkan).unwrap(), Build::Cpu);
        assert!(resolve_build("midi", Device::Card, Build::Vulkan).unwrap_err().to_string().contains("Vulkan"));
        for backend in [Build::Cuda12, Build::Cuda13, Build::Metal] {
            assert_eq!(resolve_build("midi", Device::Card, backend).unwrap(), backend);
        }
        assert_eq!(resolve_build("stems", Device::Card, Build::Vulkan).unwrap(), Build::Vulkan);
    }

    #[test]
    fn the_processor_is_the_processor_for_every_tool() {
        if Build::for_this_mac().is_some() {
            return;
        }
        for tool in TOOLS {
            assert_eq!(build(tool, Device::Cpu).unwrap(), Build::Cpu);
        }
    }
}

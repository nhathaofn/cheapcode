//! CheapCode install destination resolution and side-by-side validation, delegating
//! path safety, install-overlap and contents checks to `rune_update::win_install`.

use std::path::Path;
use std::time::Duration;

use rune_update::win_install as ru;

use super::{default_root, installed_root};
use crate::{EXE, Product};

/// The destination resolved before closing or swapping.
#[derive(Clone)]
pub struct InstallLocation {
    inner: ru::InstallLocation,
}

impl InstallLocation {
    /// `None` means the updater launched while the CheapCode install no longer exists.
    pub fn resolve(p: &Product, dir: Option<&Path>, updated: bool) -> Result<Option<Self>, String> {
        let default = default_root(p);
        let spec = p.to_spec();
        let registered = updated
            .then(|| installed_root(p))
            .flatten()
            .filter(|root| root.is_absolute() && root.join(EXE).is_file());
        let target = if updated {
            dir.or(registered.as_deref())
                .or_else(|| default.as_deref().filter(|root| root.join(EXE).is_file()))
        } else {
            dir.or(default.as_deref())
        };
        let Some(target) = target else {
            return if updated {
                Ok(None)
            } else {
                Err("no folder to install in".into())
            };
        };
        let inner = ru::InstallLocation::resolve(&spec, Some(target))?;
        Ok(Some(Self { inner }))
    }

    pub fn revalidate(&self, p: &Product) -> Result<(), String> {
        self.inner.revalidate(&p.to_spec())
    }

    pub fn root(&self) -> &Path {
        self.inner.root()
    }

    /// CheapCode installs are always side-by-side; no Electron NSIS adoption receipt path applies.
    pub fn atomic_receipt(&self) -> bool {
        false
    }

    pub fn running(&self) -> bool {
        self.inner.running()
    }

    pub fn close_running(&self, grace: Duration, send_wm_close: bool) -> bool {
        self.inner.close_running(grace, send_wm_close)
    }

    pub fn finish(
        &self,
        _p: &Product,
        _desktop_written: bool,
        _log: &dyn Fn(&str),
    ) -> Result<(), String> {
        Ok(())
    }
}

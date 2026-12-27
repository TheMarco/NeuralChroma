/* ==========================================================================
   NeuralChroma Website Interactive Controller
   - Studio Deck switcher (7 flagship studios + keyboard arrow navigation)
   - UX Redesign proof switcher
   - Cross-Platform OS install switcher + Clipboard copy
   - Native <dialog closedby="any"> lightbox with Safari light-dismiss fallback
   - Progressive-enhancement IntersectionObserver fallback for scroll reveals
   - Accessible mobile drawer toggle
   ========================================================================== */

(() => {
  'use strict';

  const STUDIOS = {
    relight: {
      src: 'manual/images/19-relight-3d-rig.jpg',
      alt: 'NeuralChroma Real-Time 3D WebGL2 Relighting Rig illuminating an architectural twilight photograph with draggable 3D Key, Rim, and Fill light orbs.',
      title: 'Real-Time 3D WebGL2 Relighting Rig',
      summary:
        'Synthesizes multi-scale surface normal maps from any 2D photograph so you can drag Key, Rim, and Fill light orbs across 3D elevation at 60fps — preserving full 16/32-bit Float HDR precision with automatic CPU fallback and Layer/Mask targeting.',
      specs: ['3× 3D Lights', '16/32-Bit HDR + CPU Fallback', 'Layer / Mask Target'],
    },
    nodes: {
      src: 'manual/images/20-node-graph-compositor.jpg',
      alt: 'NeuralChroma Visual Node-Graph Compositor wiring ML Auto-Enhance, Exposure Grade, and Micro-Sharpen nodes into Live Canvas Output.',
      title: 'Visual Node-Graph Compositor & AI Pipeline',
      summary:
        'Drag and connect GEGL filters, neural cutouts, and tone nodes with live Bézier noodles, adjust parameters non-destructively, and save reusable .neuralchroma-graph.json studio pipelines.',
      specs: ['GEGL + AI Nodes', '.neuralchroma-graph.json', 'Live Canvas DAG'],
    },
    develop: {
      src: 'manual/images/06-develop-studio.jpg',
      alt: 'NeuralChroma Camera RAW and Develop Studio displaying Lightroom .xmp preset import/export, 8-channel HSL Color Mixer, Dehaze, Clarity, Split Toning, and ACES HDR tone mapping.',
      title: 'Camera RAW, Lightroom .xmp & 32-Bit Develop Studio',
      summary:
        'Import single or folder Lightroom/ACR .xmp presets (or export your own), import .grd Gradient Maps, and grade in linear-light Float32 precision with an 8-channel HSL color mixer, Dehaze, Clarity, Split Toning, and ACES Filmic / Reinhard / Drago HDR tone mapping.',
      specs: ['Lightroom .xmp R/W', 'Linear-Light Float32', 'ACES Filmic HDR'],
    },
    cmyk: {
      src: 'manual/images/07-channels-cmyk-prepress.jpg',
      alt: 'NeuralChroma Channels and CMYK Prepress Studio showing C/M/Y/K ink plates, Total Area Coverage heatmap, and Photoshop-style Blend-If sliders.',
      title: 'Channels, CMYK Prepress & Blend-If Studio',
      summary:
        'Inspect individual R/G/B/A and C/M/Y/K ink separations, monitor live Total Area Coverage (TAC %) limits with GPU out-of-gamut alerts, and dial split-handle Blend-If luminosity compositing.',
      specs: ['Live C/M/Y/K Plates', 'TAC % Ink Heatmap', '4-Ch CMYK TIFF/JPEG'],
    },
    mockup: {
      src: 'manual/images/23-smart-mockup.jpg',
      alt: 'NeuralChroma Live Smart Mockup Studio warping editorial artwork in perspective onto hardware and packaging surfaces.',
      title: 'Live Smart-Object Mockups & Brand Kit',
      summary:
        'Corner-pin perspective warp maps any live artwork layer onto displays, packaging, and posters with shadow/specular blending, paired with a persistent Brand Kit & AI Style-Lock drawer.',
      specs: ['Perspective Warp', 'Brand Kit Tokens', 'AI Style-Lock'],
    },
    animation: {
      src: 'manual/images/25-animation-timeline.jpg',
      alt: 'NeuralChroma Animation and Motion Timeline showing onion skinning, keyframe tween tracks, and pure-Rust GIF89a export.',
      title: 'Animation Timeline & Pure-Rust GIF89a',
      summary:
        'Animate frame-by-frame or keyframe layer transforms and opacity with translucent onion-skinning overlays, then export crisp looping GIF89a files using NeuralChroma’s built-in Rust encoder.',
      specs: ['Onion Skinning', 'Keyframe Tweens', 'Pure-Rust GIF89a'],
    },
    fx: {
      src: 'manual/images/27-creative-fx-plugins.jpg',
      alt: 'NeuralChroma Pro Creative FX Suite showing 10 curated optical/analog effects alongside Modern Sandboxed Plugin SDK 2.0 (.ncplugin.json).',
      title: '10 Pro Creative FX & Modern Plugin SDK 2.0',
      summary:
        'Includes 10 curated optical/retro/3D FX plus Modern Sandboxed Plugin SDK 2.0 (.ncplugin.json): CSP-safe multi-parameter AST pixel kernels (sliders, toggles, colors, selects) and declarative Protocol v1 Action Pipelines — zero unsafe legacy .8bf DLLs.',
      specs: ['10 Curated FX', 'Plugin SDK 2.0 (.ncplugin.json)', 'CSP-Safe AST + Pipelines'],
    },
  };

  const UX_PROOFS = {
    marching: {
      src: 'manual/images/03-selection-marching-ants.jpg',
      alt: 'NeuralChroma selection marquee with animated marching ants and contextual Generative Fill and Mask Background action bar.',
      title: 'Animated Marching Ants & Contextual Selection Bar',
      caption:
        'Photoshop-style multi-contour Shift/Option boolean marching ants with cached contours (zero edit stalls), live modifier cursors, and a floating bar for Generative Fill (⇧⌘G), Mask Background, and Feather.',
    },
    palette: {
      src: 'manual/images/04-command-palette.jpg',
      alt: 'NeuralChroma natural-language Command Palette searching tools, filters, and agent commands with keyboard shortcuts.',
      title: 'Natural-Language Command Palette (⌘K)',
      caption:
        'Search any tool, filter, studio, or setting using plain-English synonyms (“magic wand”, “outline”, “3D light”) — or prefix with > to run deterministic CLI agent scripts.',
    },
    export: {
      src: 'manual/images/15-export-studio.jpg',
      alt: 'NeuralChroma Export Studio showing options for layered documents, print and web output.',
      title: 'Honest Save vs. Layered PSD/PSB & Print Export Studio',
      caption:
        'NeuralChroma 1.6 supports layered RGB PSD and PSB at 8, 16 and 32 bits per channel. Keep an XCF master to preserve local edits and inspect the handoff report before delivery.',
    },
  };

  const OS_INSTALLS = {
    macos: {
      note: 'Signed with Developer ID, <strong>Apple-notarized &amp; stapled</strong> <code>NeuralChroma.app</code> drag-to-Applications <code>.dmg</code> for <strong>macOS 15+ Apple Silicon</strong> (standalone — zero Homebrew required) with native Apple Vision, Metal acceleration, and <code>neuralchroma --mcp-stdio</code> CLI alias.',
      label: 'macOS 15+ Apple Silicon · Signed & Notarized DMG / Homebrew',
      primaryText: 'Download macOS .dmg',
      primaryHref: 'https://github.com/TheMarco/NeuralChroma/releases/download/v1.6.1/NeuralChroma-1.6.1-macos-arm64.dmg',
      secondaryText: 'All v1.6.1 Binaries',
      secondaryHref: 'https://github.com/TheMarco/NeuralChroma/releases/tag/v1.6.1',
      code: `# Download NeuralChroma-1.6.1-macos-arm64.dmg (macOS 15+ Apple Silicon) or install via Homebrew Tap
brew tap themarco/neuralchroma https://github.com/TheMarco/NeuralChroma
brew install --cask themarco/neuralchroma/neuralchroma`,
    },
    linux: {
      note: 'Standalone x86_64 <code>.AppImage</code> and Ubuntu 24.04+ / Debian <code>.deb</code> bundles (glibc 2.39+) with zero-GTK worker, portable GEGL/Babl plugins, and pure-Rust local AI fallbacks.',
      label: 'Shell · Linux AppImage / DEB (x86_64, Ubuntu 24.04+)',
      primaryText: 'Download Linux .AppImage',
      primaryHref: 'https://github.com/TheMarco/NeuralChroma/releases/download/v1.6.1/NeuralChroma_1.6.1_amd64.AppImage',
      secondaryText: 'Download .deb Package',
      secondaryHref: 'https://github.com/TheMarco/NeuralChroma/releases/download/v1.6.1/NeuralChroma_1.6.1_amd64.deb',
      code: `# Run portable AppImage or install .deb on Ubuntu 24.04+ / Debian
chmod +x NeuralChroma_1.6.1_amd64.AppImage && ./NeuralChroma_1.6.1_amd64.AppImage
# Or: sudo apt install ./NeuralChroma_1.6.1_amd64.deb`,
    },
    windows: {
      note: 'Standalone Windows x64 NSIS (<code>.exe</code>) and MSI (<code>.msi</code>) installers bundling zero-GTK <code>gimp-next-worker.exe</code>, GEGL/Babl plugins, WebGL2 HDR (with D3D11/NVIDIA GPU Safe Mode), CMYK export, and two-way MCP.',
      label: 'Windows · NSIS .exe / MSI Installer',
      primaryText: 'Download Windows .exe',
      primaryHref: 'https://github.com/TheMarco/NeuralChroma/releases/download/v1.6.1/NeuralChroma_1.6.1_x64-setup.exe',
      secondaryText: 'Download .msi Installer',
      secondaryHref: 'https://github.com/TheMarco/NeuralChroma/releases/download/v1.6.1/NeuralChroma_1.6.1_x64_en-US.msi',
      code: `# Download & run NeuralChroma_1.6.1_x64-setup.exe (or NeuralChroma_1.6.1_x64_en-US.msi)
curl.exe -fLO https://github.com/TheMarco/NeuralChroma/releases/download/v1.6.1/NeuralChroma_1.6.1_x64-setup.exe
.\\NeuralChroma_1.6.1_x64-setup.exe`,
    },
    source: {
      note: 'Build NeuralChroma 1.6.1 from the tagged sources, including the GIMP 3.2.8 paint changes. These macOS commands assume the build dependencies are installed.',
      label: 'Shell · Build & Package from Source',
      primaryText: 'Browse Source on GitHub',
      primaryHref: 'https://github.com/TheMarco/NeuralChroma/tree/v1.6.1',
      secondaryText: 'All v1.6.1 Binaries',
      secondaryHref: 'https://github.com/TheMarco/NeuralChroma/releases/tag/v1.6.1',
      code: `git clone --branch v1.6.1 https://github.com/TheMarco/NeuralChroma.git && cd NeuralChroma
meson setup _build-ref -Dmodernization-harness=true -Dcheck-update=no
ninja -C _build-ref modernization/adapter/gimp-next-worker
(cd modernization/desktop && pnpm install --frozen-lockfile && pnpm test && pnpm build)
(cd modernization/desktop/src-tauri && cargo test)
bash modernization/packaging/build_macos_release.sh _build-ref`,
    },
  };

  /* ------------------------------------------------------------------------
     1. Mobile Navigation Drawer
     ------------------------------------------------------------------------ */
  const navToggle = document.getElementById('navToggle');
  const mobileDrawer = document.getElementById('mobileDrawer');

  function setDrawerOpen(open) {
    if (!navToggle || !mobileDrawer) return;
    navToggle.setAttribute('aria-expanded', String(open));
    mobileDrawer.dataset.open = String(open);
    mobileDrawer.hidden = !open;
  }

  if (navToggle && mobileDrawer) {
    navToggle.addEventListener('click', () => {
      const isOpen = navToggle.getAttribute('aria-expanded') === 'true';
      setDrawerOpen(!isOpen);
    });

    mobileDrawer.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => setDrawerOpen(false));
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && navToggle.getAttribute('aria-expanded') === 'true') {
        setDrawerOpen(false);
        navToggle.focus();
      }
    });
  }

  /* ------------------------------------------------------------------------
     2. Interactive Studio Deck Switcher
     ------------------------------------------------------------------------ */
  const studioTabs = Array.from(document.querySelectorAll('.studio-tab'));
  const studioImg = document.getElementById('studioStageImg');
  const studioHeading = document.getElementById('studioStageHeading');
  const studioSummary = document.getElementById('studioStageSummary');
  const studioSpecs = document.getElementById('studioStageSpecs');
  const studioLightboxBtn = document.getElementById('studioLightboxBtn');

  function activateStudio(key) {
    const data = STUDIOS[key];
    if (!data || !studioImg || !studioHeading || !studioSummary || !studioSpecs || !studioLightboxBtn) return;

    studioTabs.forEach((tab) => {
      const active = tab.dataset.studio === key;
      tab.setAttribute('aria-selected', String(active));
    });

    studioImg.src = data.src;
    studioImg.alt = data.alt;
    studioHeading.textContent = data.title;
    studioSummary.textContent = data.summary;

    studioSpecs.replaceChildren(
      ...data.specs.map((spec) => {
        const pill = document.createElement('span');
        pill.className = 'spec-pill';
        pill.textContent = spec;
        return pill;
      })
    );

    studioLightboxBtn.dataset.lightboxSrc = data.src;
    studioLightboxBtn.dataset.lightboxTitle = data.title;
    studioLightboxBtn.dataset.lightboxCaption = data.summary;
  }

  studioTabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => activateStudio(tab.dataset.studio));
    tab.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault();
        const next = studioTabs[(idx + 1) % studioTabs.length];
        next.focus();
        activateStudio(next.dataset.studio);
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const prev = studioTabs[(idx - 1 + studioTabs.length) % studioTabs.length];
        prev.focus();
        activateStudio(prev.dataset.studio);
      }
    });
  });

  /* ------------------------------------------------------------------------
     3. UX Proof Switcher
     ------------------------------------------------------------------------ */
  const proofTabs = Array.from(document.querySelectorAll('.ux-proof-tab'));
  const proofImg = document.getElementById('uxProofImg');
  const proofCaption = document.getElementById('uxProofCaption');
  const proofLightboxBtn = document.getElementById('uxProofLightboxBtn');

  proofTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const data = UX_PROOFS[tab.dataset.proof];
      if (!data || !proofImg || !proofCaption || !proofLightboxBtn) return;

      proofTabs.forEach((t) => t.setAttribute('aria-selected', String(t === tab)));
      proofImg.src = data.src;
      proofImg.alt = data.alt;
      proofCaption.textContent = data.caption;
      proofLightboxBtn.dataset.lightboxSrc = data.src;
      proofLightboxBtn.dataset.lightboxTitle = data.title;
      proofLightboxBtn.dataset.lightboxCaption = data.caption;
    });
  });

  /* ------------------------------------------------------------------------
     4. Cross-Platform OS Install Switcher
     ------------------------------------------------------------------------ */
  const osTabs = Array.from(document.querySelectorAll('.os-tab'));
  const installNote = document.getElementById('installNote');
  const installLabel = document.getElementById('installLabel');
  const installCode = document.getElementById('installCode');
  const installPrimaryBtn = document.getElementById('installPrimaryBtn');
  const installSecondaryBtn = document.getElementById('installSecondaryBtn');

  osTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const data = OS_INSTALLS[tab.dataset.os];
      if (!data || !installNote || !installLabel || !installCode) return;

      osTabs.forEach((t) => t.setAttribute('aria-selected', String(t === tab)));
      installNote.innerHTML = data.note;
      installLabel.textContent = data.label;
      installCode.querySelector('code').textContent = data.code;
      if (installPrimaryBtn && data.primaryHref) {
        installPrimaryBtn.textContent = data.primaryText;
        installPrimaryBtn.href = data.primaryHref;
      }
      if (installSecondaryBtn && data.secondaryHref) {
        installSecondaryBtn.textContent = data.secondaryText;
        installSecondaryBtn.href = data.secondaryHref;
      }
    });
  });

  /* ------------------------------------------------------------------------
     5. Copy-to-Clipboard Controls
     ------------------------------------------------------------------------ */
  document.querySelectorAll('[data-copy-target]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = document.getElementById(btn.dataset.copyTarget);
      if (!target) return;
      const text = target.textContent.trim();
      const prev = btn.textContent;
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = 'Copied';
      } catch {
        const range = document.createRange();
        range.selectNodeContents(target);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        btn.textContent = 'Selected';
      }
      window.setTimeout(() => {
        btn.textContent = prev;
      }, 1800);
    });
  });

  /* ------------------------------------------------------------------------
     6. Native <dialog closedby="any"> Lightbox + Safari Light-Dismiss Fallback
     ------------------------------------------------------------------------ */
  const lightbox = document.getElementById('lightbox');
  const lightboxImg = document.getElementById('lightboxImg');
  const lightboxTitle = document.getElementById('lightboxTitle');
  const lightboxCaption = document.getElementById('lightboxCaption');
  const lightboxClose = document.getElementById('lightboxClose');

  function openLightbox(trigger) {
    if (!lightbox || !lightboxImg || !lightboxTitle || !lightboxCaption) return;
    const src = trigger.dataset.lightboxSrc;
    if (!src) return;

    lightboxImg.src = src;
    lightboxImg.alt = trigger.dataset.lightboxTitle || 'NeuralChroma screenshot';
    lightboxTitle.textContent = trigger.dataset.lightboxTitle || 'NeuralChroma Screenshot';
    lightboxCaption.textContent = trigger.dataset.lightboxCaption || '';

    if (typeof lightbox.showModal === 'function') {
      lightbox.showModal();
    } else {
      lightbox.setAttribute('open', '');
    }
  }

  document.querySelectorAll('[data-lightbox-src]').forEach((trigger) => {
    trigger.addEventListener('click', () => openLightbox(trigger));
  });

  if (lightboxClose && lightbox) {
    lightboxClose.addEventListener('click', () => lightbox.close());
  }

  // Mandatory Safari light-dismiss fallback when closedby="any" is unsupported
  if (lightbox && !('closedBy' in HTMLDialogElement.prototype)) {
    lightbox.addEventListener('click', (event) => {
      if (event.target !== lightbox) return;
      const rect = lightbox.getBoundingClientRect();
      const clickedInside =
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;
      if (!clickedInside) {
        lightbox.close();
      }
    });
  }

  /* ------------------------------------------------------------------------
     7. Scroll-Reveal Progressive Enhancement (IO Fallback only when CSS view()
        scroll-driven animations are unsupported and motion is allowed)
     ------------------------------------------------------------------------ */
  const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const supportsViewTimeline =
    typeof CSS !== 'undefined' &&
    CSS.supports('(animation-timeline: view()) and (animation-range: entry)');

  if (!prefersReduced && !supportsViewTimeline && 'IntersectionObserver' in window) {
    const reveals = document.querySelectorAll('.reveal');
    reveals.forEach((el) => el.classList.add('is-hidden-io'));

    const io = new IntersectionObserver(
      (entries, observer) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible-io');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08 }
    );

    reveals.forEach((el) => io.observe(el));
  }
})();

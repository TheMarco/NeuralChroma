adapter_sources = files(
  'gimp_next_session.c',
  '../../plug-ins/file-jpeg/jpeg-icc.c',
)

m1_harness_exe = executable('gimp-next-m1-harness',
  adapter_sources,
  'm1_harness.c',
  include_directories: [ rootInclude, rootAppInclude ],
  c_args: [
    libapp_c_args,
    '-DGIMP_CONSOLE_COMPILATION',
    '-DM1_SOURCE_ROOT="@0@"'.format(meson.project_source_root()),
  ],
  dependencies: [ gimpconsole_deps, libjpeg, libtiff ],
  link_with: [ libapp_console, console_libapps, app_libgimps ],
  link_args: link_args,
  win_subsystem: 'console',
  install: false,
)

m1_worker_exe = executable('gimp-next-worker',
  adapter_sources,
  'gimp_next_worker.c',
  'gimp_next_shapes.c',
  'gimp_next_paint.c',
  'gimp_next_adjustments.c',
  'gimp_next_text.c',
  'gimp_next_request.c',
  'gimp_next_png8.c',
  'gimp_next_slices.c',
  'gimp_next_json.c',
  'gimp_next_cache.c',
  override_options: get_option('modernization-sanitize-worker') ? ['b_sanitize=address,undefined', 'b_lundef=false'] : [],
  include_directories: [ rootInclude, rootAppInclude ],
  c_args: [
    libapp_c_args,
    '-DGIMP_CONSOLE_COMPILATION',
    '-DM1_SOURCE_ROOT="@0@"'.format(meson.project_source_root()),
  ],
  dependencies: [ gimpconsole_deps, json_glib, libjpeg, libtiff, libpng ],
  link_with: [ libapp_console, console_libapps, app_libgimps ],
  link_args: link_args,
  win_subsystem: 'console',
  install: false,
)

test('m1-harness-f0',
  m1_harness_exe,
  args: [
    '--f0',             meson.project_source_root() / 'modernization/fixtures/f0/f0.xcf',
    '--out-dir',        meson.current_build_dir() / 'm1-out',
    '--ref-rgba',       meson.project_source_root() / 'modernization/fixtures/f0/f0-reference.rgba',
    '--missing-op-xcf', meson.project_source_root() / 'modernization/fixtures/f0/f0-missing-op.xcf',
  ],
  env: [
    'G_DEBUG=fatal-warnings',
  ],
  suite: 'modernization',
  is_parallel: false,
  priority: 100,
  timeout: 120,
)

if meson.can_run_host_binaries()
  test('m1-worker-protocol',
    python,
    args: [
      meson.project_source_root() / 'modernization/tests/test_worker_protocol.py',
      m1_worker_exe,
    ],
    env: [ 'G_DEBUG=fatal-warnings' ],
    suite: 'modernization',
    timeout: 120,
  )

  test('m3-workflows',
    python,
    args: [
      meson.project_source_root() / 'modernization/tests/test_m3_workflows.py',
      m1_worker_exe,
    ],
    env: [ 'G_DEBUG=fatal-warnings' ],
    suite: 'modernization',
    timeout: 120,
  )

  test('m4-acceptance',
    python,
    args: [
      meson.project_source_root() / 'modernization/tests/test_m4_acceptance.py',
      m1_worker_exe,
    ],
    env: [ 'G_DEBUG=fatal-warnings' ],
    suite: 'modernization',
    timeout: 120,
  )

  test('everyday-workflows',
    python,
    args: [
      meson.project_source_root() / 'modernization/tests/test_everyday.py',
      m1_worker_exe,
    ],
    env: [ 'G_DEBUG=fatal-warnings' ],
    suite: 'modernization',
    timeout: 120,
  )

  test('m4-smoke-a15',
    python,
    args: [
      meson.project_source_root() / 'modernization/tests/test_m4_smoke_a15.py',
      m1_worker_exe,
    ],
    env: [ 'G_DEBUG=fatal-warnings' ],
    suite: 'modernization',
    timeout: 120,
  )

  test('m5-artwork',
    python,
    args: [
      meson.project_source_root() / 'modernization/tests/test_m5_artwork.py',
      m1_worker_exe,
    ],
    env: [ 'G_DEBUG=fatal-warnings' ],
    suite: 'modernization',
    timeout: 120,
  )

  test('m6-assist',
    python,
    args: [
      meson.project_source_root() / 'modernization/tests/test_m6_assist.py',
      m1_worker_exe,
    ],
    env: [ 'G_DEBUG=fatal-warnings' ],
    suite: 'modernization',
    timeout: 120,
  )

  test('m7-automation',
    python,
    args: [
      meson.project_source_root() / 'modernization/tests/test_m7_automation.py',
      m1_worker_exe,
    ],
    env: [ 'G_DEBUG=fatal-warnings' ],
    suite: 'modernization',
    timeout: 120,
  )

  test('m8-schema-upgrade',
    python,
    args: [
      meson.project_source_root() / 'modernization/tests/test_m8_schema_upgrade.py',
      m1_worker_exe,
    ],
    env: [ 'G_DEBUG=fatal-warnings' ],
    suite: 'modernization',
    timeout: 120,
  )

  test('v121-regressions',
    python,
    args: [
      meson.project_source_root() / 'modernization/tests/test_v121_regressions.py',
      m1_worker_exe,
    ],
    env: [ 'G_DEBUG=fatal-warnings' ],
    suite: 'modernization',
    timeout: 120,
  )

  test('m5-a11-accessibility',
    python,
    args: [
      meson.project_source_root() / 'modernization/tests/test_m5_a11_accessibility.py',
      meson.project_source_root() / 'modernization/desktop',
    ],
    suite: 'modernization',
    timeout: 60,
  )

  # The crash and short-write probes require SIGKILL and RLIMIT_FSIZE.
  if not platform_windows
    test('m1-fault-probes',
      python,
      args: [
        meson.project_source_root() / 'modernization/tests/test_m15_faults.py',
        m1_worker_exe,
      ],
      env: [ 'G_DEBUG=fatal-warnings' ],
      suite: 'modernization',
      timeout: 120,
    )
  endif

  test('m1-stock-gimp-roundtrip',
    python,
    args: [
      meson.project_source_root() / 'modernization/fixtures/run_in_build_gimp.py',
      meson.project_build_root(),
      meson.project_source_root() / 'modernization/tests/verify_f0_roundtrip.py',
    ],
    env: [
      'GIMP_NEXT_VERIFY_XCF='          + (meson.current_build_dir() / 'm1-out/f0-revised-2.xcf'),
      'GIMP_NEXT_VERIFY_HARNESS_RGBA=' + (meson.current_build_dir() / 'm1-out/f0-revised-2-harness.rgba'),
      'GIMP_NEXT_VERIFY_MERGED_RGBA='  + (meson.current_build_dir() / 'm1-out/f0-revised-2-merged.rgba'),
    ],
    suite: 'modernization',
    is_parallel: false,
    priority: 50,
    timeout: 120,
  )
endif

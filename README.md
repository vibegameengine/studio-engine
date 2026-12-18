# `@vibegameengine/studio-engine`

Standalone WebGPU 3D viewport, plugin workspace shell, and atomic UI kit built on **Three.js WebGPU (`three/webgpu` + `three/tsl`)** and React. Contains zero domain-specific coupling and is designed to be mounted into any 3D editor host as a git submodule.

## Core Capabilities

- **WebGPU Rendering & Custom Pipeline Hooks (`StudioViewportEngine`)**:
  - Supports both self-owned `THREE.WebGPURenderer` and external renderer injection (`externalRenderer`) plus pluggable custom render pipelines (`setCustomRenderPipeline`) so a host can switch between built-in Lite WebGPU rendering and an AAA deferred renderer on the same `THREE.Scene`.
  - Procedural `PMREMGenerator` + `RoomEnvironment` reflections, 3-point warm/cool studio lighting rig, floor grid, contact shadow, and 50/50 split comparison groups.
- **Blender-Style Viewport Navigation & Manipulation**:
  - Perspective / Orthographic camera rig (`5`), smooth damped Numpad view presets (`1`, `3`, `7`, `9`, `0`, `F`), interactive 3D SVG `AxisGizmo`, and `TransformControls` (`Orbit`, `Move`, `Rotate`, `Scale`) with custom plugin anchor attachment (`attachCustomGizmo`).
- **Extensible Plugin System (`StudioPlugin<TApi>`)**:
  - Lifecycle hooks for GLB/Object3D asset ingestion (`onModelLoaded`), per-frame simulation ticks (`onTick`), capture-phase viewport modal tools (`onPointerDown` / `onPointerMove` / `onPointerUp`), custom gizmo anchors, lighting updates, and clean resource disposal.
- **Composable Workspace UI Shell & Atomic UI Kit**:
  - `StudioWorkspaceShell`, `StudioTopBar`, `StudioToolRail`, `AxisGizmo`, `MiniSlider`, `useStudioHistory`.
  - Pure atomic UI controls (`@vibegameengine/studio-engine` or `@vibegameengine/studio-engine/ui/kit`): `ControlSection`, `SliderControl`, `ToggleControl`, `SelectControl`, `SegmentedControl`, `ActionButton`, `PresetStrip`, `TextControl`, `ReadoutRow`, `useScrubNumber`.

## Installing as a Git Submodule

```bash
git submodule add https://github.com/vibegameengine/studio-engine.git packages/studio-engine
```

In your host `tsconfig.json` and `vite.config.ts`, alias `@vibegameengine/studio-engine` to `./packages/studio-engine/src`.

For Tailwind v4 hosts, include the submodule source in your CSS entry and import slider styles if not already defined:

```css
@source "../packages/studio-engine/src/**/*.{ts,tsx}";
@import "@vibegameengine/studio-engine/styles.css";
```

## License

[GNU General Public License v3.0 (GPL-3.0-only)](./LICENSE) © VibeGameEngine

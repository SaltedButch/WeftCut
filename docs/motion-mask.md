# Motion Mask (fork feature, 0.4)

Select a video clip. Open **Effect → Add → Motion Mask** or **Attribute → Effects → Motion Mask**. Both routes open the same dialog. Choose a frame where the subject is visible, then drag from one corner of the subject to the opposite corner in the dialog. Closing before applying leaves the effect chain unchanged. Remove any static rectangle added by an earlier build before starting.

The tracker scans both directions over the clip’s time window. Auto compares local CPU and WebGPU matching times on the selection. WebGPU can also be requested directly. A device failure switches matching to the CPU.

Use Play to review the entire range. Report miss pauses playback and reveals the subject. Click its center to correct the track. The correction respects earlier manual anchors. Review gap jumps to an unresolved span. Confirm absence hides the mask throughout the displayed interval, so only use it after checking that whole interval. For a partial absence, correct any visible frames first. Undo correction restores the last edit. Select Reviewed and Apply mask to add an editable effect in one history entry.

The dialog reads the original video via the local media protocol, Mediabunny and WebCodecs. It displays the source before other effects, cropping, flips or composition transforms. No server, token, external browser or model is required. The stored effect uses normalized source coordinates and clip-local Hold keys. Pixi maps the region through the sprite matrix during preview and export. A channel with more than 4096 changes exceeds the resident evaluator limit. Split such clips first.

## Privacy and compatibility

The source and the project still contain the original images. The opaque rectangle has fixed size, can drift and cannot guarantee anonymization. Use an adequate margin and review the complete exported file. Effects bypass, disabled layers, overlapping footage and editing the tracks can expose sensitive areas. Use this fork for export. Older builds can silently skip unknown effects, including Motion Mask.

## Validation

Run the motionMask Vitest suite and the Electron motion-mask.spec.ts test with the normal WeftCut development tools. The latter creates a synthetic moving target and checks the exported video. No user footage belongs in fixtures.

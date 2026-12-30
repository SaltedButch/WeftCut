# Motion Mask (fork feature, 0.4)

Select a video clip. Open **Effect → Add → Motion Mask** or **Attribute → Effects → Motion Mask**. Both routes open the same dialog. Choose a frame where the subject is visible, then drag from one corner of the subject to the opposite corner in the dialog. Closing before applying leaves the effect chain unchanged. Remove any static rectangle added by an earlier build before starting.

The tracker scans both directions over the clip’s time window. Auto compares local CPU and WebGPU matching times on the selection. WebGPU can also be requested directly. A device failure switches matching to the CPU.

## Review the tracking

Use **Play** to check the full clip. Drag the slider or step one frame at a time with **−1** and **+1**. Amber marks show unresolved spans. **Previous gap** and **Next gap** move between them. The tracker can also drift outside those spans.

- If the mask misses a visible subject, choose **Report miss** during playback or while paused. The frame freezes and the mask disappears. Click the subject’s center once. The tracker corrects the nearby trajectory, then searches other unresolved spans of this mask using the corrected appearance. Each span starts with a full-frame search. Ambiguous frames remain marked for review. Check the recovered frames before applying. **Cancel** leaves the track unchanged. **Stop tracking** discards the unfinished correction and its automatic matches together. **Undo correction** reverses both in one step.
- If the subject has left the frame, choose **Subject absent**. The initial range covers the current gap, or just the current frame outside a gap. Seek to the first and last absent frames and choose **Set start** and **Set end** respectively. **Play range** previews those frames. **Confirm absence** removes the mask and any manual anchors throughout that inclusive range.
- **Undo correction** restores up to 20 edits during this session. Corrections respect other manual anchors and confirmed absences.

Resolve every gap, review the full clip, then select **Reviewed** and **Apply mask**. The editor adds one editable effect in one history entry.

The dialog reads the original video via the local media protocol, Mediabunny and WebCodecs. It displays the source before other effects, cropping, flips or composition transforms. No server, token, external browser or model is required. The stored effect uses normalized source coordinates and clip-local Hold keys. Pixi maps the region through the sprite matrix during preview and export. A channel with more than 4096 changes exceeds the resident evaluator limit. Split such clips first.

## Multiple subjects and emoji

Choose **Emoji** or leave **Solid color** selected. An emoji is centered on the opaque rectangle so that transparent parts of the glyph cannot reveal the underlying subject. The local system font determines its appearance. Change the emoji later in the numbered **Motion Mask** card in **Effect** without running the tracker again.

After reviewing a subject, choose **Apply & add another** to save that mask and draw the next one at the same frame. Use **Apply mask** for the last subject. Each effect has its own track, visibility and undo entry. Closing the dialog discards only the unfinished selection. To add a mask later, open **Motion Mask** again.

**Show other masks** affects this dialog only. Turn it off to see a subject behind an existing mask. Tracking always uses the original video. The review canvas shows enabled masks in chain order, before other effects and composition transforms.

## Privacy and compatibility

The source and the project still contain the original images. The opaque rectangle has fixed size, can drift and cannot guarantee anonymization. Use an adequate margin and review the complete exported file. Effects bypass, disabled layers, overlapping footage and editing the tracks can expose sensitive areas. Use this fork for export. Older builds can silently skip unknown effects, including Motion Mask.

## Validation

Run the motionMask Vitest suite and the Electron motion-mask.spec.ts test with the normal WeftCut development tools. The latter creates a synthetic moving target and checks the exported video. No user footage belongs in fixtures.

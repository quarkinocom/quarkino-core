import type {
  DescribeImageInput,
  DescribeImageResult,
  ProviderContext,
  VisionProvider,
} from "./types.js";

/**
 * The development vision provider (M61 T61.8) — the echo family's third member.
 *
 * Its output says what it is, for the reason the generation echo's does: alt
 * text that read like a real description would sit in front of an editor as a
 * plausible suggestion, and the whole point of a suggestion is that somebody
 * decides whether to keep it. It also never pretends to have SEEN anything —
 * it names the request, not the picture.
 */
export const echoVisionProvider: VisionProvider = {
  key: "echo",
  label: "Echo (development — describes the request instead of the image)",
  labelKey: "automation.adapter.echo",
  credentialFields: [],
  settingFields: [],
  // It answers from this process: nothing is sent and nobody charges for it.
  metered: false,

  describeImage(
    input: DescribeImageInput,
    _context: ProviderContext,
  ): Promise<DescribeImageResult> {
    return Promise.resolve({
      altText: `[no provider configured] describe_image was shown a ${input.mimeType} image (${input.locale})`,
      usage: { units: 1, unitKind: "images" },
    });
  },
};

/**
 * What `svg.ts` writes out again: DOMPurify's SVG profile
 * (https://github.com/cure53/DOMPurify/blob/main/src/tags.ts, `attrs.ts`), in the
 * names' own case, less what an icon has no use for (SVG fonts, `<font>`, which
 * ends foreign content in an HTML page, `<metadata>`, `<image>`, whose picture
 * would be an outside reference) and with `<use>`, `<animate>` and `<set>` under the
 * conditions `svg.ts` states. A name that is not here is dropped, whatever it is:
 * `<script>`, `<foreignObject>`, every `on*` handler, `xml:base`.
 */

const words = (list: string): ReadonlySet<string> => new Set(list.trim().split(/\s+/));

export const SVG_ELEMENTS = words(`
  svg g defs symbol use a view switch title desc style
  path rect circle ellipse line polyline polygon
  text tspan textPath
  linearGradient radialGradient stop pattern marker clipPath mask filter
  animate set animateMotion animateTransform mpath
  feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting
  feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR
  feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset fePointLight
  feSpecularLighting feSpotLight feTile feTurbulence
`);

/** Attributes no renderer reads as CSS or as an address: any text will do. */
export const TEXT_ATTRIBUTES = words(`id class role lang tabindex version systemLanguage`);

/** What a drawing animates. Never `href`, `style`, `class` or a handler. */
export const ANIMATED_ATTRIBUTES = words(`
  x y x1 y1 x2 y2 cx cy r rx ry fx fy fr dx dy width height d points offset viewBox
  opacity fill fill-opacity stroke stroke-opacity stroke-width stroke-dasharray stroke-dashoffset
  stop-color stop-opacity flood-color flood-opacity lighting-color color
  display visibility font-size letter-spacing startOffset textLength pathLength
  stdDeviation baseFrequency scale seed values amplitude exponent slope intercept tableValues
  k1 k2 k3 k4 radius azimuth elevation surfaceScale refX refY markerWidth markerHeight
`);

export const ANIMATED_TRANSFORMS = words(`transform gradientTransform patternTransform`);

/** Attributes whose value is checked (`isSafeSvgValue`). */
export const SVG_ATTRIBUTES = words(`
  viewBox preserveAspectRatio width height x y x1 y1 x2 y2 cx cy r rx ry fx fy fr d points
  pathLength transform transform-origin transform-box style media type
  fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin
  stroke-miterlimit stroke-dasharray stroke-dashoffset opacity color display visibility overflow
  clip clip-path clip-rule clipPathUnits mask mask-type maskUnits maskContentUnits filter
  filterUnits primitiveUnits isolation mix-blend-mode enable-background vector-effect paint-order
  pointer-events cursor direction unicode-bidi writing-mode
  color-interpolation color-interpolation-filters color-rendering shape-rendering text-rendering
  image-rendering
  marker marker-start marker-mid marker-end markerWidth markerHeight markerUnits refX refY orient
  offset stop-color stop-opacity gradientUnits gradientTransform spreadMethod
  patternUnits patternContentUnits patternTransform
  font font-family font-size font-size-adjust font-stretch font-style font-variant font-weight
  text-anchor text-decoration letter-spacing word-spacing kerning baseline-shift
  alignment-baseline dominant-baseline dx dy rotate textLength lengthAdjust startOffset method
  spacing side
  attributeName attributeType begin dur end min max restart repeatCount repeatDur calcMode values
  keyTimes keySplines keyPoints from to by additive accumulate path origin
  in in2 result mode operator k1 k2 k3 k4 stdDeviation edgeMode order kernelMatrix divisor bias
  targetX targetY kernelUnitLength preserveAlpha surfaceScale diffuseConstant specularConstant
  specularExponent limitingConeAngle azimuth elevation z pointsAtX pointsAtY pointsAtZ scale
  xChannelSelector yChannelSelector flood-color flood-opacity lighting-color radius
  baseFrequency numOctaves seed stitchTiles tableValues slope intercept amplitude exponent
`);

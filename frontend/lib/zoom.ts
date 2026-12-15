export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Where a picture lies on its stage: its top left corner in px, and how many px show one pixel of the picture. */
export interface View extends Point {
  scale: number;
}

// Past four px a pixel the picture is blocks; a small one may still be doubled over its fit.
const kMost = 4;
const kOverFit = 2;
// A double press goes to the picture's own pixels, but no less than twice and no more than four times the fit.
const kNear = { least: 2, most: 4 };

function between(value: number, least: number, most: number): number {
  return Math.min(Math.max(value, least), most);
}

/** The whole picture centred, as large as the stage holds it. */
export function fitted(picture: Size, stage: Size): View {
  const scale = Math.min(stage.width / picture.width, stage.height / picture.height);
  return { scale, x: (stage.width - picture.width * scale) / 2, y: (stage.height - picture.height * scale) / 2 };
}

/** The scale a double press goes to from the fit. */
export function nearScale(fit: number): number {
  return between(1, fit * kNear.least, fit * kNear.most);
}

/** A view scaled to scale, kept between the fit and the most, with the picture's point under from brought under to. */
export function scaledAt(view: View, scale: number, fit: number, from: Point, to: Point = from): View {
  const next = between(scale, fit, Math.max(kMost, fit * kOverFit));
  const by = next / view.scale;
  return { scale: next, x: to.x - (from.x - view.x) * by, y: to.y - (from.y - view.y) * by };
}

function along(at: number, length: number, room: number): number {
  return length <= room ? (room - length) / 2 : between(at, room - length, 0);
}

/** The view moved so that the picture leaves no gap at a side it can cover, and lies centred along one it cannot. */
export function covering(view: View, picture: Size, stage: Size): View {
  return {
    scale: view.scale,
    x: along(view.x, picture.width * view.scale, stage.width),
    y: along(view.y, picture.height * view.scale, stage.height),
  };
}

/** The view a share of the way from one to another; a point that lies at one place in both stays there all the way. */
export function mixed(from: View, to: View, share: number): View {
  const mix = (a: number, b: number) => a + (b - a) * share;
  return { scale: mix(from.scale, to.scale), x: mix(from.x, to.x), y: mix(from.y, to.y) };
}

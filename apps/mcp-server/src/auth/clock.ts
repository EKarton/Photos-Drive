/** Provides the current epoch time in milliseconds. */
export interface Clock {
  now(): number;
}

/** Default Clock implementation backed by Date.now(). */
export class SystemClock implements Clock {
  now(): number {
    return Date.now();
  }
}

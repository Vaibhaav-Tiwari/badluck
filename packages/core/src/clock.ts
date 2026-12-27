/** The oscillator and wall clock of one machine. Times are integer µs. */
export class MachineClock {
  /** Local time elapsed since the start of the run, as of `#since`. */
  #local = 0;
  #since = 0;
  #rate = 1;
  /** Wall clock minus local time. */
  #offset = 0;

  local(t: number): number {
    return this.#local + Math.round((t - this.#since) * this.#rate);
  }

  wall(t: number): number {
    return this.local(t) + this.#offset;
  }

  jump(by: number): void {
    this.#offset += by;
  }

  get drift(): number {
    return this.#rate - 1;
  }

  setDrift(t: number, drift: number): void {
    this.#local = this.local(t);
    this.#since = t;
    this.#rate = 1 + drift;
  }

  /** How long the simulation must wait for `duration` of local time to pass. */
  toGlobal(duration: number): number {
    return this.#rate === 1 ? duration : Math.ceil(duration / this.#rate);
  }
}

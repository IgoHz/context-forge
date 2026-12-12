import type { TokenEstimator } from "../domain/context-assembler.js";

export class ApproximateTokenEstimator implements TokenEstimator {
  constructor(private readonly charactersPerToken = 4) {
    if (!Number.isFinite(charactersPerToken) || charactersPerToken <= 0) {
      throw new RangeError("charactersPerToken must be a positive number");
    }
  }

  estimate(text: string): number {
    return Math.ceil(text.length / this.charactersPerToken);
  }
}

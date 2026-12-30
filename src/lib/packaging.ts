export const packLabels = { UN: "Unidade", FD: "Fardo", CX: "Caixa" };
export type PackCode = keyof typeof packLabels;
export type PackConfig = { units: number; retail: number; wholesale?: number };
export type Packages = Partial<Record<"FD" | "CX", PackConfig>>;
export const packCodes = ["FD", "CX"] as const;

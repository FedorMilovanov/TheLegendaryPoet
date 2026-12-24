import { clsx, type ClassValue } from "clsx";

// Joins classes without resolving conflicts: a caller must choose one utility
// per property. tailwind-merge would add about 25 KB to the entry bundle.
export function cn(...inputs: ClassValue[]) {
  return clsx(inputs);
}

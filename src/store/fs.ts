import { statSync } from "node:fs";

/** True if `path` exists and is a directory (follows symlinks). */
export function isDirectory(path: string): boolean {
    try {
        return statSync(path).isDirectory();
    } catch {
        return false;
    }
}

/** True if `path` exists and is a regular file (follows symlinks). */
export function isFile(path: string): boolean {
    try {
        return statSync(path).isFile();
    } catch {
        return false;
    }
}

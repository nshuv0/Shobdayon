import { hasErrors, renderJson, renderText } from "../../validation/report";
import { DatasetIOError, validateDataset } from "../../validation/validate";

export async function runValidate(opts: {
    strict: boolean;
    format: "text" | "json";
    data: string;
}): Promise<number> {
    try {
        const report = await validateDataset(opts.data, { strict: opts.strict });
        process.stdout.write(opts.format === "json" ? renderJson(report) : renderText(report));
        return hasErrors(report) ? 1 : 0;
    } catch (e) {
        if (e instanceof DatasetIOError) {
            process.stderr.write(`${e.message}\n`);
            return 2;
        }
        throw e;
    }
}

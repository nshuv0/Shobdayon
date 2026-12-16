import type { Audio, Citation, Image } from "../schema/entry";
import { SHOBDAYON_SOURCE_ID } from "../schema/vocab";
import { UPLOAD_LICENSE } from "./limits";

/** An image item for a stored upload. Licence, author and citation are set here, never by the form. */
export function newImage(file: string, caption: string | null, uploader: string): Image {
    return {
        id: "",
        file,
        caption_bn: caption,
        author: uploader,
        license: { ...UPLOAD_LICENSE },
        original_url: null,
        sources: [uploadCitation(uploader)],
    };
}

/** An audio item for a stored upload. */
export function newAudio(file: string, uploader: string): Audio {
    return { file, contributor: uploader, sources: [uploadCitation(uploader)] };
}

function uploadCitation(uploader: string): Citation {
    return { source: SHOBDAYON_SOURCE_ID, note: `Uploaded by ${uploader}` };
}

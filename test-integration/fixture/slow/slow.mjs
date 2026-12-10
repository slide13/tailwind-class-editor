// Takes three seconds to load, so that a document can be closed meanwhile.
await new Promise((resolve) => setTimeout(resolve, 3000));

export default function () {}

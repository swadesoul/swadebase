import { setCaptured } from "./fakes.ts";
export function serve(handler: any) { setCaptured(handler); return Promise.resolve(); }

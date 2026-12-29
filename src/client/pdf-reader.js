// Both callers are lazy. Include the parser in their retryable static
// graph instead of letting unpdf cache a failed nested dynamic import.
import {definePDFJSModule,getDocumentProxy} from 'unpdf';
import * as engine from 'unpdf/pdfjs';
definePDFJSModule(()=>Promise.resolve(engine));
export {getDocumentProxy};

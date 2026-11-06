import { File, Paths } from 'expo-file-system';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';

/** Coach/athlete-entered text goes into HTML for the print engine, so escape it. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Shared page styling for printed reports. */
export const PDF_BASE_CSS = `
  body { font-family: -apple-system, Helvetica, Arial, sans-serif; color: #141311; margin: 32px; }
  h1 { font-size: 22px; margin: 0 0 2px; }
  .sub { color: #6A6963; font-size: 13px; margin-bottom: 18px; }
  h2 { font-size: 16px; border-bottom: 2px solid #141311; padding-bottom: 3px; margin: 22px 0 8px; }
`;

/** Renders HTML to a PDF and opens the share sheet (print, AirDrop, save to Files). */
export async function sharePdfFromHtml(html: string, title: string): Promise<void> {
  const { uri } = await Print.printToFileAsync({ html });
  // printToFileAsync names the file with a random id; copy to a readable name for the share sheet.
  const named = new File(Paths.cache, `${title.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'report'}.pdf`);
  if (named.exists) named.delete();
  new File(uri).copy(named);
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(named.uri, { mimeType: 'application/pdf', dialogTitle: title, UTI: 'com.adobe.pdf' });
  }
}

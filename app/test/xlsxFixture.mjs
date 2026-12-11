/*
 * A workbook laid out as Excel writes one, for the spreadsheet tests: shared strings (one with
 * rich-text runs and a phonetic guide), a shared formula down a column, custom and built-in number
 * formats, a merged title, a second sheet referred to by name, a defined name, a hidden column
 * range, conditional formatting and a function Integra does not have (its saved value kept).
 */

import { zipSync, strToU8 } from 'fflate';

const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';

export const SHEET1 = `${XML}<worksheet xmlns="${S}" xmlns:r="${R}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="x14ac" xmlns:x14ac="http://schemas.microsoft.com/office/spreadsheetml/2009/9/ac"><dimension ref="A1:E7"/><sheetViews><sheetView tabSelected="1" workbookViewId="0"><selection activeCell="B6" sqref="B6"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15" x14ac:dyDescent="0.25"/><cols><col min="1" max="1" width="18.7109375" customWidth="1"/><col min="6" max="16384" width="9.140625" hidden="1"/></cols><sheetData>`
  + `<row r="1" spans="1:5" ht="21" customHeight="1" x14ac:dyDescent="0.35"><c r="A1" s="1" t="s"><v>0</v></c></row>`
  + `<row r="2" spans="1:5"><c r="A2" t="s"><v>1</v></c><c r="B2" t="s"><v>2</v></c><c r="C2" t="s"><v>3</v></c><c r="D2" t="s"><v>4</v></c><c r="E2" t="s"><v>8</v></c></row>`
  + `<row r="3" spans="1:5"><c r="A3" t="s"><v>5</v></c><c r="B3" s="2"><v>1200</v></c><c r="C3" s="2"><v>1150.5</v></c><c r="D3" s="3"><f>C3/B3</f><v>0.95875</v></c><c r="E3" s="4"><v>45940</v></c></row>`
  + `<row r="4" spans="1:5"><c r="A4" t="s"><v>6</v></c><c r="B4" s="2"><v>400</v></c><c r="C4" s="2"><v>432</v></c><c r="D4" s="3"><f t="shared" ref="D4:D5" si="0">C4/B4</f><v>1.08</v></c><c r="E4" s="4"><v>45941</v></c></row>`
  + `<row r="5" spans="1:5"><c r="A5" t="s"><v>7</v></c><c r="B5" s="2"><v>150</v></c><c r="C5" s="2"><v>90</v></c><c r="D5" s="3"><f t="shared" si="0"/><v>0.6</v></c><c r="E5" s="4"><v>45942</v></c></row>`
  + `<row r="6" spans="1:5"><c r="A6" t="s"><v>9</v></c><c r="B6" s="2"><f>SUM(B3:B5)</f><v>1750</v></c><c r="C6" s="2"><f>SUM(C3:C5)</f><v>1672.5</v></c><c r="D6" s="3"><f>C6/B6</f><v>0.955714285714286</v></c></row>`
  + `<row r="7" spans="1:5"><c r="A7" t="s"><v>10</v></c><c r="B7" s="2"><f>Rates!B2*B6</f><v>87.5</v></c><c r="C7"><f>_xlfn.FORECAST.LINEAR(4,B3:B5,C3:C5)</f><v>123.45</v></c><c r="D7"><f>Threshold</f><v>0.9</v></c></row>`
  + `</sheetData><mergeCells count="1"><mergeCell ref="A1:E1"/></mergeCells><conditionalFormatting sqref="D3:D6"><cfRule type="cellIs" dxfId="0" priority="1" operator="lessThan"><formula>0.9</formula></cfRule></conditionalFormatting><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;

export const SHEET2 = `${XML}<worksheet xmlns="${S}" xmlns:r="${R}"><dimension ref="A1:B2"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Tax</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Rate</t></is></c><c r="B2" s="3"><v>0.05</v></c></row></sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;

const STRINGS = ['Household budget — October', 'Item', 'Planned', 'Spent', 'Used', 'Rent', 'Groceries', 'Transit', 'Paid on', 'Total', 'Tax'];

/** The fixture workbook; `sheet2` replaces the second sheet's XML. */
export function excelLikeWorkbook({ sheet2 = SHEET2 } = {}) {
  const sst = `${XML}<sst xmlns="${S}" count="${STRINGS.length}" uniqueCount="${STRINGS.length}">`
    + STRINGS.map((s, i) => (i === 0 ? `<si><r><rPr><b/><sz val="14"/></rPr><t>Household budget</t></r><r><t xml:space="preserve"> — October</t></r><rPh sb="0" eb="1"><t>ハ</t></rPh></si>` : `<si><t>${s}</t></si>`)).join('') + '</sst>';
  const styles = `${XML}<styleSheet xmlns="${S}"><numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/><numFmt numFmtId="165" formatCode="d\\ mmm"/></numFmts><fonts count="2"><font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font><font><b/><sz val="14"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="9" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="1"><dxf><font><color rgb="FF9C0006"/></font></dxf></dxfs></styleSheet>`;
  const files = {
    '[Content_Types].xml': `${XML}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`,
    '_rels/.rels': `${XML}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId2" Type="${R}/extended-properties" Target="docProps/app.xml"/><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'docProps/app.xml': `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Excel</Application></Properties>`,
    'xl/workbook.xml': `${XML}<workbook xmlns="${S}" xmlns:r="${R}"><fileVersion appName="xl" lastEdited="7" lowestEdited="7" rupBuild="27425"/><workbookPr defaultThemeVersion="202300"/><bookViews><workbookView xWindow="-120" yWindow="-120" windowWidth="29040" windowHeight="15720"/></bookViews><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/><sheet name="Rates" sheetId="2" r:id="rId2"/></sheets><definedNames><definedName name="Threshold">0.9</definedName><definedName name="_xlnm.Print_Area" localSheetId="0">Budget!$A$1:$E$7</definedName></definedNames><calcPr calcId="191029"/></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId3" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${R}/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId4" Type="${R}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': SHEET1,
    'xl/worksheets/sheet2.xml': sheet2,
    'xl/sharedStrings.xml': sst,
    'xl/styles.xml': styles,
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])));
}

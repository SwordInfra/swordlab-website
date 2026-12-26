// One constant PDF for all keys. No request data, credentials or private storage
// enter the document. Use ASCII so string offsets are byte offsets in the xref.
const page=[
  '.95 .92 .98 rg',
  '56 232 m 80 232 l 86.6 232 92 237.4 92 244 c 92 268 l 92 274.6 86.6 280 80 280 c',
  '56 280 l 49.4 280 44 274.6 44 268 c 44 244 l 44 237.4 49.4 232 56 232 c h f',
  '.45 .25 .68 RG 2.2 w 1 j',
  '61 257 m 61 261 l 61 270 75 270 75 261 c 75 257 l S 58 245 20 12 re S',
  '.45 .25 .68 rg BT /F2 20 Tf 105 250 Td (Orna) Tj ET',
  '.13 .10 .20 rg BT /F2 31 Tf 44 179 Td (Protected document) Tj ET',
  '.28 .25 .32 rg BT /F1 16 Tf 44 139 Td',
  '(Sign in to Orna in a browser with the extension installed.) Tj',
  '0 -26 Td (Then open this PDF from your Orna bookshelf.) Tj ET'
].join('\n');

function protectedNotice(){
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 540 330] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    '<< /Length '+page.length+' >>\nstream\n'+page+'\nendstream'
  ];
  let pdf='%PDF-1.4\n',xref='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n';
  for(const [index,object] of objects.entries()){
    xref+=String(pdf.length).padStart(10,'0')+' 00000 n \n';
    pdf+=(index+1)+' 0 obj\n'+object+'\nendobj\n';
  }
  return new TextEncoder().encode(pdf+xref+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF\n');
}
const notice=protectedNotice();

export function pdfEntry(method){
  const headers={
    'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer',
    'X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff'
  };
  if(method!=='GET'&&method!=='HEAD')return new Response(null,{status:405,headers:{...headers,Allow:'GET, HEAD'}});
  return new Response(method==='HEAD'?null:notice,{headers:{
    ...headers,'Content-Type':'application/pdf','Content-Disposition':'inline; filename="Orna.pdf"',
    'Content-Length':String(notice.byteLength)
  }});
}

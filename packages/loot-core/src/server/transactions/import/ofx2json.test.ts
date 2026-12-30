import { readFileSync } from 'node:fs';

import { html2Plain, ofx2json } from './ofx2json';

describe('html2Plain', () => {
  test('regular text works', async () => {
    expect(html2Plain('Hello, world!')).toBe('Hello, world!');
    expect(html2Plain('Hello, <b>world</b>!')).toBe('Hello, <b>world</b>!');
  });

  test('brackets are unescaped', async () => {
    expect(html2Plain('Hello, &lt;world&gt;!')).toBe('Hello, <world>!');
  });
  test('apostrophes are unescaped', async () => {
    expect(html2Plain('Hello, &#39;world&#39;!')).toBe("Hello, 'world'!");
  });
  test('quotes are unescaped', async () => {
    expect(html2Plain('Hello, &quot;world&quot;!')).toBe('Hello, "world"!');
  });
  test('ampersands are unescaped', async () => {
    expect(html2Plain('Hello, &amp;world&amp;!')).toBe('Hello, &world&!');
    expect(html2Plain('Hello, &#038;world&#038;!')).toBe('Hello, &world&!');
  });
  test('no double unescaping with other entities', async () => {
    expect(html2Plain('Hello, &amp;#038;world&amp;#038;!')).toBe(
      'Hello, &#038;world&#038;!',
    );
    expect(html2Plain('Hello, &#038;amp;world&#038;amp;!')).toBe(
      'Hello, &amp;world&amp;!',
    );
    expect(html2Plain('Hello, &amp;quot;world&amp;quot;!')).toBe(
      'Hello, &quot;world&quot;!',
    );
  });
});

function readFixture(name: string): string {
  return readFileSync(`${__dirname}/../../../mocks/files/${name}`, 'utf8');
}

/** A minimal bank statement with the given BANKID/ACCTID. */
function bankStatement(bankId: string, acctId: string): string {
  return `<STMTTRNRS>
  <STMTRS>
    <BANKACCTFROM><BANKID>${bankId}</BANKID><ACCTID>${acctId}</ACCTID></BANKACCTFROM>
    <BANKTRANLIST>
      <STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260101000000<TRNAMT>-1.00<FITID>F${acctId}<NAME>V</STMTTRN>
    </BANKTRANLIST>
  </STMTRS>
</STMTTRNRS>`;
}

const OFX_HEADERS = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
ENCODING:USASCII
CHARSET:1252

`;

describe('ofxIdentities', () => {
  test('a bank statement uses BANKID|ACCTID, not the institution', async () => {
    const result = await ofx2json(readFixture('data.ofx'));
    expect(result.ofxIdentities).toEqual(['012345678|123456789123']);
  });

  test('a credit-card statement uses ORG|FID|ACCTID', async () => {
    const result = await ofx2json(readFixture('credit-card.ofx'));
    expect(result.ofxIdentities).toEqual([
      'Apple Card|12345|7dc6a2fd-2124-457a-a14',
    ]);
  });

  test('a file with no FI block still gets the bank identity', async () => {
    const result = await ofx2json(readFixture('data-payee-memo.ofx'));
    expect(result.ofxIdentities).toEqual(['012345678|123456789123']);
  });

  test('a file with no account identity yields none', async () => {
    const file = `${OFX_HEADERS}<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
    expect((await ofx2json(file)).ofxIdentities).toEqual([]);
  });

  test('every statement in a multi-statement file gets an identity', async () => {
    const file = `${OFX_HEADERS}<OFX><BANKMSGSRSV1>
      ${bankStatement('B1', 'A1')}
      ${bankStatement('B1', 'A2')}
    </BANKMSGSRSV1></OFX>`;
    expect((await ofx2json(file)).ofxIdentities).toEqual(['B1|A1', 'B1|A2']);
  });

  test('a bank statement without BANKID falls back to ORG|FID|ACCTID', async () => {
    const from = '<BANKACCTFROM><ACCTID>A1</ACCTID></BANKACCTFROM>';
    const fi =
      '<SIGNONMSGSRSV1><SONRS><FI><ORG>Bank</ORG><FID>42</FID></FI></SONRS></SIGNONMSGSRSV1>';
    const file = `${OFX_HEADERS}<OFX>${fi}<BANKMSGSRSV1>
      <STMTTRNRS><STMTRS>${from}<BANKTRANLIST></BANKTRANLIST></STMTRS></STMTTRNRS>
    </BANKMSGSRSV1></OFX>`;
    expect((await ofx2json(file)).ofxIdentities).toEqual(['Bank|42|A1']);
  });

  test('an investment statement uses INVACCTFROM with the institution', async () => {
    const inv = `<INVSTMTTRNRS><INVSTMTRS>
      <INVACCTFROM><BROKERID>B1</BROKERID><ACCTID>INV-1</ACCTID></INVACCTFROM>
      <INVTRANLIST></INVTRANLIST>
    </INVSTMTRS></INVSTMTTRNRS>`;
    const fi =
      '<SIGNONMSGSRSV1><SONRS><FI><ORG>Broker</ORG><FID>9</FID></FI></SONRS></SIGNONMSGSRSV1>';
    const file = `${OFX_HEADERS}<OFX>${fi}<INVSTMTMSGSRSV1>${inv}</INVSTMTMSGSRSV1></OFX>`;
    expect((await ofx2json(file)).ofxIdentities).toEqual(['Broker|9|INV-1']);
  });

  test('a mixed file only collects identities from the imported statement kind', async () => {
    const cc = `<CCSTMTTRNRS><CCSTMTRS>
      <CCACCTFROM><ACCTID>CC-1</ACCTID></CCACCTFROM>
      <BANKTRANLIST></BANKTRANLIST>
    </CCSTMTRS></CCSTMTTRNRS>`;
    const file = `${OFX_HEADERS}<OFX>
      <SIGNONMSGSRSV1><SONRS><FI><ORG>Bank</ORG><FID>123</FID></FI></SONRS></SIGNONMSGSRSV1>
      <BANKMSGSRSV1>${bankStatement('B1', 'A1')}</BANKMSGSRSV1>
      <CREDITCARDMSGSRSV1>${cc}</CREDITCARDMSGSRSV1>
    </OFX>`;
    // Credit-card statements win in getStmtTrn, so only the CC identity is
    // recorded; the bank statement's transactions were not imported.
    expect((await ofx2json(file)).ofxIdentities).toEqual(['Bank|123|CC-1']);
  });

  test('a mixed file with bank and investment statements uses only the imported investment identity', async () => {
    const inv = `<INVSTMTTRNRS><INVSTMTRS>
      <INVACCTFROM><ACCTID>INV-1</ACCTID></INVACCTFROM>
      <INVTRANLIST></INVTRANLIST>
    </INVSTMTRS></INVSTMTTRNRS>`;
    const file = `${OFX_HEADERS}<OFX>
      <SIGNONMSGSRSV1><SONRS><FI><ORG>Bank</ORG><FID>123</FID></FI></SONRS></SIGNONMSGSRSV1>
      <BANKMSGSRSV1>${bankStatement('B1', 'A1')}</BANKMSGSRSV1>
      <INVSTMTMSGSRSV1>${inv}</INVSTMTMSGSRSV1>
    </OFX>`;
    expect((await ofx2json(file)).ofxIdentities).toEqual(['Bank|123|INV-1']);
  });

  test('separator characters in identity components are escaped', async () => {
    const bankBank = bankStatement('B1', '1|A');
    const cc = `<CCSTMTTRNRS><CCSTMTRS>
      <CCACCTFROM><ACCTID>A</ACCTID></CCACCTFROM>
      <BANKTRANLIST></BANKTRANLIST>
    </CCSTMTRS></CCSTMTTRNRS>`;
    const fi =
      '<SIGNONMSGSRSV1><SONRS><FI><ORG>B1</ORG><FID>1</FID></FI></SONRS></SIGNONMSGSRSV1>';
    const bankFile = `${OFX_HEADERS}<OFX>${fi}<BANKMSGSRSV1>${bankBank}</BANKMSGSRSV1></OFX>`;
    const ccFile = `${OFX_HEADERS}<OFX>${fi}<CREDITCARDMSGSRSV1>${cc}</CREDITCARDMSGSRSV1></OFX>`;
    expect((await ofx2json(bankFile)).ofxIdentities).toEqual(['B1|1\\|A']);
    expect((await ofx2json(ccFile)).ofxIdentities).toEqual(['B1|1|A']);
  });

  test('backslashes in identity components are escaped too', async () => {
    const file = `${OFX_HEADERS}<OFX><BANKMSGSRSV1>${bankStatement(
      'B',
      'a\\|b',
    )}</BANKMSGSRSV1></OFX>`;
    expect((await ofx2json(file)).ofxIdentities).toEqual(['B|a\\\\\\|b']);
  });

  test('text-valued bank and credit-card aggregates yield an identity', async () => {
    const bankFile = `${OFX_HEADERS}<OFX>
      <SIGNONMSGSRSV1><SONRS><FI><ORG>Bank</ORG><FID>123</FID></FI></SONRS></SIGNONMSGSRSV1>
      <BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM>B1|A</BANKACCTFROM>
      <BANKTRANLIST></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1>
    </OFX>`;
    const ccFile = `${OFX_HEADERS}<OFX>
      <SIGNONMSGSRSV1><SONRS><FI><ORG>Bank</ORG><FID>123</FID></FI></SONRS></SIGNONMSGSRSV1>
      <CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CCACCTFROM>CC-1</CCACCTFROM>
      <BANKTRANLIST></BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1>
    </OFX>`;
    expect((await ofx2json(bankFile)).ofxIdentities).toEqual([
      'Bank|123|B1\\|A',
    ]);
    expect((await ofx2json(ccFile)).ofxIdentities).toEqual(['Bank|123|CC-1']);
  });

  test('repeated ACCTID produces one identity per distinct id', async () => {
    const from =
      '<BANKACCTFROM><BANKID>B1</BANKID><ACCTID>A1</ACCTID><ACCTID>A2</ACCTID><ACCTID>A1</ACCTID><ACCTID></ACCTID></BANKACCTFROM>';
    const file = `${OFX_HEADERS}<OFX><BANKMSGSRSV1>
      <STMTTRNRS><STMTRS>${from}<BANKTRANLIST></BANKTRANLIST></STMTRS></STMTTRNRS>
    </BANKMSGSRSV1></OFX>`;
    expect((await ofx2json(file)).ofxIdentities).toEqual(['B1|A1', 'B1|A2']);
  });

  test('duplicate identities across statements are deduped', async () => {
    const file = `${OFX_HEADERS}<OFX><BANKMSGSRSV1>
      ${bankStatement('B1', 'A1')}
      ${bankStatement('B1', 'A1')}
    </BANKMSGSRSV1></OFX>`;
    expect((await ofx2json(file)).ofxIdentities).toEqual(['B1|A1']);
  });

  test('separator and backslash in BANKID, ORG and FID are escaped', async () => {
    const bankFile = `${OFX_HEADERS}<OFX><BANKMSGSRSV1>${bankStatement(
      'B|1\\2',
      'A1',
    )}</BANKMSGSRSV1></OFX>`;
    expect((await ofx2json(bankFile)).ofxIdentities).toEqual(['B\\|1\\\\2|A1']);

    const fi =
      '<SIGNONMSGSRSV1><SONRS><FI><ORG>O|1\\2</ORG><FID>F|1\\2</FID></FI></SONRS></SIGNONMSGSRSV1>';
    const ccFile = `${OFX_HEADERS}<OFX>${fi}<CREDITCARDMSGSRSV1>
      <CCSTMTTRNRS><CCSTMTRS><CCACCTFROM><ACCTID>A1</ACCTID></CCACCTFROM>
      <BANKTRANLIST></BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS>
    </CREDITCARDMSGSRSV1></OFX>`;
    expect((await ofx2json(ccFile)).ofxIdentities).toEqual([
      'O\\|1\\\\2|F\\|1\\\\2|A1',
    ]);
  });

  test('repeated ACCTID in a credit-card statement yields one identity per id', async () => {
    const file = `${OFX_HEADERS}<OFX>
      <SIGNONMSGSRSV1><SONRS><FI><ORG>Bank</ORG><FID>123</FID></FI></SONRS></SIGNONMSGSRSV1>
      <CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS>
        <CCACCTFROM><ACCTID>A1</ACCTID><ACCTID>A2</ACCTID><ACCTID>A1</ACCTID></CCACCTFROM>
        <BANKTRANLIST></BANKTRANLIST>
      </CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1>
    </OFX>`;
    expect((await ofx2json(file)).ofxIdentities).toEqual([
      'Bank|123|A1',
      'Bank|123|A2',
    ]);
  });

  test('repeated ACCTID in an investment statement yields one identity per id', async () => {
    const file = `${OFX_HEADERS}<OFX>
      <SIGNONMSGSRSV1><SONRS><FI><ORG>Broker</ORG><FID>9</FID></FI></SONRS></SIGNONMSGSRSV1>
      <INVSTMTMSGSRSV1><INVSTMTTRNRS><INVSTMTRS>
        <INVACCTFROM><ACCTID>INV-1</ACCTID><ACCTID>INV-2</ACCTID><ACCTID>INV-1</ACCTID></INVACCTFROM>
        <INVTRANLIST></INVTRANLIST>
      </INVSTMTRS></INVSTMTTRNRS></INVSTMTMSGSRSV1>
    </OFX>`;
    expect((await ofx2json(file)).ofxIdentities).toEqual([
      'Broker|9|INV-1',
      'Broker|9|INV-2',
    ]);
  });

  test('an ambiguous repeated BANKID yields no bank identity', async () => {
    const file = `${OFX_HEADERS}<OFX>
      <SIGNONMSGSRSV1><SONRS><FI><ORG>Bank</ORG><FID>123</FID></FI></SONRS></SIGNONMSGSRSV1>
      <BANKMSGSRSV1><STMTTRNRS><STMTRS>
        <BANKACCTFROM><BANKID>B1</BANKID><BANKID>B2</BANKID>
        <ACCTID>A1</ACCTID></BANKACCTFROM>
        <BANKTRANLIST></BANKTRANLIST>
      </STMTRS></STMTTRNRS></BANKMSGSRSV1>
    </OFX>`;
    // No reliable bank id, and this is a bank statement (no CC/INV block),
    // so the ORG/FID fallback does not apply either.
    expect((await ofx2json(file)).ofxIdentities).toEqual([]);
  });

  test('repeated identical BANKID still yields the bank identity', async () => {
    const file = `${OFX_HEADERS}<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS>
      <BANKACCTFROM><BANKID>B1</BANKID><BANKID>B1</BANKID>
      <ACCTID>A1</ACCTID></BANKACCTFROM>
      <BANKTRANLIST></BANKTRANLIST>
    </STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
    expect((await ofx2json(file)).ofxIdentities).toEqual(['B1|A1']);
  });

  test('an ambiguous repeated ORG or FID yields no fallback identity', async () => {
    const from = '<CCACCTFROM><ACCTID>A1</ACCTID></CCACCTFROM>';
    const cc = `<CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS>${from}
      <BANKTRANLIST></BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1>`;
    const org =
      '<SIGNONMSGSRSV1><SONRS><FI><ORG>O1</ORG><ORG>O2</ORG><FID>1</FID></FI></SONRS></SIGNONMSGSRSV1>';
    const fid =
      '<SIGNONMSGSRSV1><SONRS><FI><ORG>O1</ORG><FID>1</FID><FID>2</FID></FI></SONRS></SIGNONMSGSRSV1>';
    expect(
      (await ofx2json(`${OFX_HEADERS}<OFX>${org}${cc}</OFX>`)).ofxIdentities,
    ).toEqual([]);
    expect(
      (await ofx2json(`${OFX_HEADERS}<OFX>${fid}${cc}</OFX>`)).ofxIdentities,
    ).toEqual([]);
  });

  test('SGML text-valued aggregate and repeated ACCTID work through the mangler', async () => {
    // True SGML: no closing tags, which forces the sgml2Xml fallback.
    const file = `${OFX_HEADERS}<OFX>
<SIGNONMSGSRSV1>
<SONRS>
<FI>
<ORG>Bank
<FID>123
</FI>
</SONRS>
</SIGNONMSGSRSV1>
<BANKMSGSRSV1>
<STMTTRNRS>
<STMTRS>
<BANKACCTFROM>
<BANKID>B1
<ACCTID>A1
<ACCTID>A2
</BANKACCTFROM>
<BANKTRANLIST>
</BANKTRANLIST>
</STMTRS>
</STMTTRNRS>
</BANKMSGSRSV1>
</OFX>`;
    expect((await ofx2json(file)).ofxIdentities).toEqual(['B1|A1', 'B1|A2']);
  });
});

describe('ofx2json investment statements', () => {
  const investmentOfx = (cashTransactions: string[]) =>
    [
      'OFXHEADER:100',
      'DATA:OFXSGML',
      'VERSION:102',
      'ENCODING:USASCII',
      'CHARSET:1252',
      '',
      '<OFX><INVSTMTMSGSRSV1><INVSTMTTRNRS><TRNUID>0<INVSTMTRS><DTASOF>20260301<CURDEF>USD<INVTRANLIST><DTSTART>20260201<DTEND>20260301',
      ...cashTransactions.map(
        (trn, i) =>
          `<INVBANKTRAN><STMTTRN><TRNTYPE>${trn}<DTPOSTED>2026020${i + 1}120000<TRNAMT>${i + 1}0.00<FITID>fit-${i}<NAME>Cash ${i}</STMTTRN><SUBACCTFUND>CASH</INVBANKTRAN>`,
      ),
      '</INVTRANLIST></INVSTMTRS></INVSTMTTRNRS></INVSTMTMSGSRSV1></OFX>',
    ].join('\n');

  test('reads a statement with a single cash transaction', async () => {
    const { transactions } = await ofx2json(investmentOfx(['CREDIT']));
    expect(transactions).toMatchObject([
      { amount: '10.00', fitId: 'fit-0', name: 'Cash 0', date: '2026-02-01' },
    ]);
  });

  test('reads a statement with several cash transactions', async () => {
    const { transactions } = await ofx2json(investmentOfx(['CREDIT', 'DEBIT']));
    expect(transactions.map(t => t.fitId)).toEqual(['fit-0', 'fit-1']);
  });
});

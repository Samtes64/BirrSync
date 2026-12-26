import { cleanTransactionId, digitsOnly } from './clean-transaction-id.js';

describe('cleanTransactionId', () => {
  it('upper-cases and trims', () => expect(cleanTransactionId('  djd1r7ktjj ')).toBe('DJD1R7KTJJ'));
  it('takes the token from a pasted CBE receipt link', () => {
    expect(cleanTransactionId('https://mbreciept.cbe.com.et/v2-hfHCxHC6unkKSXCtrNI1')).toBe('V2-HFHCXHC6UNKKSXCTRNI1');
    expect(cleanTransactionId('https://mbreciept.cbe.com.et/v2-abc?x=1#y')).toBe('V2-ABC');
  });
  it('is empty for nothing', () => expect(cleanTransactionId(undefined)).toBe(''));
  it('digitsOnly keeps digits', () => expect(digitsOnly('(+251) 911-22 3344')).toBe('251911223344'));
});

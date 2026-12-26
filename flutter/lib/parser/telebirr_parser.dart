class ParsedReceipt {
  final String provider;
  final String transactionId;
  final double amount;
  final String? senderName;
  final String? maskedPhone;
  final String? phoneSuffix;
  final int timestamp;
  final String raw;

  ParsedReceipt({
    required this.provider,
    required this.transactionId,
    required this.amount,
    this.senderName,
    this.maskedPhone,
    this.phoneSuffix,
    required this.timestamp,
    required this.raw,
  });

  Map<String, dynamic> toJson() => {
        'provider': provider,
        'transaction_id': transactionId,
        'amount': amount,
        'sender_name': senderName,
        'masked_phone': maskedPhone,
        'phone_suffix': phoneSuffix,
        'device_time': timestamp,
        'raw': raw,
      };

  @override
  String toString() {
    return 'ParsedReceipt($provider, $transactionId, ETB $amount, sender: $senderName, phone/acc: $maskedPhone)';
  }
}

/// Short codes the real payment messages come from. Anything else is ignored, whatever its text says:
/// anyone can text the merchant phone "you have received ETB 500, transaction number X".
const Set<String> telebirrSenders = {'127'};
const Set<String> cbeSenders = {'CBE', 'CBEBIRR'};

String normalizeSender(String sender) => sender.toUpperCase().replaceAll(RegExp(r'[^A-Z0-9]'), '');

bool isTelebirrSender(String sender) => telebirrSenders.contains(normalizeSender(sender));
bool isCbeSender(String sender) => cbeSenders.contains(normalizeSender(sender));

/// True only for messages from Telebirr or CBE themselves. The body is not trusted to decide this.
bool isFinancialSender(String sender, String body) => isTelebirrSender(sender) || isCbeSender(sender);

/// Parses receipt body into structured data
ParsedReceipt? parseReceipt(String sender, String text, int smsTimestamp) {
  final cleanText = text.replaceAll('\r\n', ' ').replaceAll('\n', ' ').trim();

  // 1. Telebirr (sender 127 only)
  if (isTelebirrSender(sender)) {
    // Only money coming in: the amount must sit in a "received"/"credited" phrase (English) or a
    // "<amount> ብር ከ <name> ... ገቢ ተደርጎልዎታል" sentence (Amharic). "You have transferred/paid ..." also
    // carries a transaction number and must never count as a payment received.
    final amountEnglish = RegExp(
      r'(?:received|credited(?:\s+with)?)\s+(?:ETB\s*)?([0-9,]+(?:\.[0-9]{1,2})?)',
      caseSensitive: false,
    );
    final amountAmharic = RegExp(r'([0-9,]+(?:\.[0-9]{1,2})?)\s*(?:ብር|ETB)\s*ከ', caseSensitive: false);
    final amountMatch = amountEnglish.firstMatch(cleanText) ??
        (cleanText.contains('ገቢ ተደርጎልዎታል') ? amountAmharic.firstMatch(cleanText) : null);
    if (amountMatch == null) return null;

    // Transaction ID:
    // "Your transaction number is DJD1R7KTJJ"
    // "የግብይት ቁጥርዎ DJD1R7KTJJ"
    // "transaction number: DJD1R7KTJJ"
    final txnRegex = RegExp(
      r'(?:transaction\s*number\s*(?:is|:)?|የግብይት\s*ቁጥር(?:ዎ)?(?:\s*ነው)?[:\s]+|txn\s*id[:\s]+)\s*([A-Z0-9]{6,20})',
      caseSensitive: false,
    );
    final txnMatch = txnRegex.firstMatch(cleanText);

    // Sender Name & Masked Phone: "from Abebe Kebede(2519****4819)" or "ከ Abebe Kebede(2519****4819)"
    final senderRegex = RegExp(
      r'(?:from|ከ)\s+([A-Za-z\s]+?)\s*\(([0-9\*\+]+)\)',
      caseSensitive: false,
    );
    final senderMatch = senderRegex.firstMatch(cleanText);

    if (txnMatch != null) {
      final txnId = txnMatch.group(1)!.trim().toUpperCase();
      final amountStr = amountMatch.group(1)!.replaceAll(',', '');
      final amount = double.tryParse(amountStr);

      if (amount != null) {
        String? senderName = senderMatch?.group(1)?.trim();
        String? maskedPhone = senderMatch?.group(2)?.trim();

        // If masked phone was found, extract last 4 digits
        String? phoneSuffix;
        if (maskedPhone != null && maskedPhone.length >= 4) {
          final digitsOnly = maskedPhone.replaceAll(RegExp(r'[^0-9]'), '');
          if (digitsOnly.length >= 4) {
            phoneSuffix = digitsOnly.substring(digitsOnly.length - 4);
          }
        }

        return ParsedReceipt(
          provider: 'TELEBIRR',
          transactionId: txnId,
          amount: amount,
          senderName: senderName,
          maskedPhone: maskedPhone,
          phoneSuffix: phoneSuffix,
          timestamp: smsTimestamp,
          raw: text,
        );
      }
    }
  }

  // 2. Commercial Bank of Ethiopia (sender CBE only); debits are never payments received
  if (isCbeSender(sender)) {
    if (RegExp(r'\bdebited\b', caseSensitive: false).hasMatch(cleanText)) return null;
    // CBE Transaction ID / Receipt token:
    // Pattern A (Modern mobile banking receipt URL): https://mbreciept.cbe.com.et/v2-hfHCxHC6unkKSXCtrNI1
    final cbeUrlRegex = RegExp(
      r'https?:\/\/mbreciept\.cbe\.com\.et\/([A-Za-z0-9\-_]+)',
      caseSensitive: false,
    );

    // Pattern B (Traditional Ref): Ref: FT2410290001
    final cbeRefRegex = RegExp(
      r'(?:ref|reference|txn\s*id)\s*[:\s]+([A-Za-z0-9\-_]+)',
      caseSensitive: false,
    );

    final urlMatch = cbeUrlRegex.firstMatch(cleanText);
    final refMatch = cbeRefRegex.firstMatch(cleanText);
    final txnId = urlMatch?.group(1)?.trim() ?? refMatch?.group(1)?.trim();

    // Received Amount (capture specifically the received amount, not current balance)
    final amountRegex = RegExp(
      r'(?:received|credited(?:\s+with)?|deposited)\s+(?:ETB\s*)?([0-9,]+(?:\.[0-9]{1,2})?)',
      caseSensitive: false,
    );
    final amountMatch = amountRegex.firstMatch(cleanText);

    // Sender details:
    // Format A: "from account 1**9482 (Abebe Kebede) to your account 1**2233"
    final cbeAccountTransferRegex = RegExp(
      r'from\s+account\s+([0-9\*\+]+)\s*\(([^)]+)\)',
      caseSensitive: false,
    );

    // Format B: "by Dawit Kebede. Ref: FT..."
    final cbeByRegex = RegExp(
      r'(?:by|from)\s+([A-Za-z\s]+?)(?:\.\s*Ref|\s*Ref|\s*to\s*your|\s*on|\s*$)',
      caseSensitive: false,
    );

    final transferMatch = cbeAccountTransferRegex.firstMatch(cleanText);
    final byMatch = cbeByRegex.firstMatch(cleanText);

    String? senderName;
    String? maskedPhone;
    String? phoneSuffix;

    if (transferMatch != null) {
      maskedPhone = transferMatch.group(1)?.trim();
      senderName = transferMatch.group(2)?.trim();
      if (maskedPhone != null) {
        final digits = maskedPhone.replaceAll(RegExp(r'[^0-9]'), '');
        if (digits.length >= 4) {
          phoneSuffix = digits.substring(digits.length - 4);
        }
      }
    } else if (byMatch != null) {
      senderName = byMatch.group(1)?.trim();
    }

    if (txnId != null && amountMatch != null) {
      final amountStr = amountMatch.group(1)!.replaceAll(',', '');
      final amount = double.tryParse(amountStr);

      if (amount != null) {
        return ParsedReceipt(
          provider: 'CBE',
          transactionId: txnId,
          amount: amount,
          senderName: senderName,
          maskedPhone: maskedPhone,
          phoneSuffix: phoneSuffix,
          timestamp: smsTimestamp,
          raw: text,
        );
      }
    }
  }

  return null;
}

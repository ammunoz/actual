# Importing Transactions

There are various ways to get transactions into Actual.

## Linked Bank Import

Actual Budget supports [linking your bank accounts](../advanced/bank-sync.md) to sync using SimpleFIN, GoCardless or Pluggy.ai.

There are also [community projects](../community-repos.md) that implement bank syncing.

## Import Financial Files

A quick way to import transactions is to login to your bank's website and download a file.

Actual supports importing CSV, QIF, OFX, QFX and CAMT files. Your bank probably allows you to download one of these formats (OFX/QFX is recommended).

1. Open the account you want to import transactions into.
2. Press the **Import** button and select the file.

## Keyboard Import Review (Optional)

Actual has an optional review for OFX and QFX imports that you drive from the keyboard. It is off by default, and turning it on does not change how anything else works.

To turn it on, open the command bar with <Key mod="ctrl" fixed k="k" /> (or <Key mod="cmd" fixed k="k" /> on macOS), search for **Keyboard import review**, and choose it. To turn it off, do the same thing again.

When it is on, importing an OFX or QFX file opens the review instead of the usual import dialog. The review shows every row the file contains, and what Actual would do with it.

The list shows each row's date, payee, category, amount and status. A caption above the columns names the account the rows will land in. Above the list, the status line shows how far through the file you are, how many rows will import, and the inflow and outflow totals.

The detail section below the list is about the row you are on, and is split into two columns. **Transaction** shows the file's own details and what will land in your budget, grouped under **From the bank** and **In your budget**. The date is spelled out in full, and the amount shows your budget's currency. **Review status** leads with the gate's decision at the trust level you chose, then explains why; when the row is flagged, a **Why?** link shows what each trust level would do. **Rules** names the fields any rules set, and reveals the rest when more than two are set. **Actions** holds the row's commands, each with its key, and stays in place while the two columns scroll. The detail section does not change size as you move between rows.

<img width="800" loading="lazy" alt="The keyboard import review: the file's rows with their status, a row being edited field by field, a rule being created, and the imported transactions landing in the budget" src="/img/transactions/importing-keyboard-review.gif" />

| Key                                         | What it does                                           |
| ------------------------------------------- | ------------------------------------------------------ |
| <Key k="j" />, <Key k="k" />                | Move to the next or previous row                       |
| <Key arrow="down" />, <Key arrow="up" />    | The same, with the arrow keys                          |
| <Key k="g" />, <Key mod="shift" k="g" />    | Jump to the first or last row                          |
| <Key k="n" />, <Key mod="shift" k="n" />    | Jump to the next or previous row that needs attention  |
| <Key k="a" />                               | Accept the row and move on                             |
| <Key mod="ctrl" k="a" />                    | Accept the row and stay on it                          |
| <Key mod="ctrl shift" k="a" />              | Accept the row even if the review is not sure about it |
| <Key k="r" />                               | Drop the row and move on                               |
| <Key k="u" />                               | Undo the last decision                                 |
| <Key k="e" />                               | Edit the row's fields one after another                |
| <Key k="p" />                               | Edit the payee                                         |
| <Key k="c" />                               | Edit the category                                      |
| <Key k="m" />                               | Edit the notes                                         |
| <Key mod="shift" k="4" />                   | Edit the amount                                        |
| <Key k="d" />                               | Edit the date                                          |
| <Key k="s" />                               | Split the row across categories                        |
| <Key k="t" />                               | Make the row a transfer                                |
| <Key mod="shift" k="e" />                   | Edit the rules on this row                             |
| <Key k="1" />, <Key k="2" />, <Key k="3" /> | Choose how careful Actual is about the rows            |
| <Key mod="shift" k="a" />                   | Accept every row                                       |
| <Key mod="shift" k="r" />                   | Drop every row                                         |
| <Key k="w" />                               | Put the review aside, and pick it up again later       |
| <Key mod="ctrl" k="s" />                    | Apply the import                                       |
| <Key k="escape" />                          | Close the review                                       |
| <Key k="?" />                               | Show the keys                                          |

<Key k="e" /> edits a row's fields one after another: the payee, then the category, then the notes, and then the amount if the row is flagged about it. Each field you confirm moves on to the next. Confirming the last one accepts the row, just as <Key k="a" /> does, and moves you to the next row.

The review leaves out the fields it has no business offering: the category of a transfer or a split, the amount of a split, and any field a rule already controls. Press <Key k="p" />, <Key k="c" />, <Key k="m" /> or <Key k="d" /> to edit one field on its own instead; those edits save the change without accepting the row, so you still accept it with <Key k="a" />.

<Key k="1" />, <Key k="2" /> and <Key k="3" /> choose how careful the review is: paranoid, cautious or trusted. The header shows the level and the key that selects it.

<Key mod="shift" k="e" /> opens the rules that touched the row, so you can see what they did and change them. The picker also offers to write a rule for this row's vendor or payee, or to open a blank rule in the rule editor. Any rule you create applies to future transactions; it does not change the transactions you already have.

<Key k="escape" /> closes the review. If you have made any decisions or edits, the review asks first, and lets you keep reviewing, save the review for later, or discard it. You can also put it aside at any time with <Key k="w" />.

<Key mod="ctrl" k="s" /> applies the import. To take the whole import back, press <Key mod="ctrl" k="z" /> once afterwards. If an import fails partway, the review tells you what happened, and the same undo takes back the part that was saved.

The review holds back the rows it is not sure about, and says why: a payee it does not know, a transaction that repeats an earlier one, or a row whose amount or date the file did not supply properly. You can accept most of these rows anyway with <Key mod="ctrl shift" k="a" />, or fix them first. A row whose amount or date cannot be used is different: it has to be fixed or dropped.

Press <Key k="n" /> to go to the next row that needs attention: one the review holds back or flags, and that you have not decided about yet. <Key mod="shift" k="n" /> goes to the previous one.

A transaction you have already reconciled is left alone. The review says so and does not let you edit the row.

A row you have not looked at is imported anyway. The review counts them as **Unreviewed**, and the count of the rows that will actually land is **Will import**.

If you put a review aside with <Key k="w" />, the command bar offers **Resume the import review** the next time you open it. The review is kept on the device you made it on, not synced to your other devices.

### Files With Several Accounts

A file is imported into the account you opened the review for, and every row of the file goes into it.

If your bank put the transactions of more than one account into a single file, they all come here. The review reads the bank's account details from the file to suggest an account and to warn you when they do not match, but it cannot tell which row belongs to which account, so it cannot send part of the file elsewhere. Ask your bank for one file per account.

:::note
The payee names you remember are remembered for the whole budget, not per account. If the same vendor name appears in two accounts and you pick a different payee for each, only the last choice is remembered.
:::

## Import CSV Files

If your bank doesn't support downloading financial files, you can import a CSV file instead.

1. Open the account you want to import transactions into.
2. Press the **Import** button and select the file.
3. Select the **CSV** option.
4. Set up the fields to match the CSV file.
   - For the "CSV Fields" dropdowns, leave them as "Choose field…" to leave the related field blank. Otherwise select the column from your CSV that corresponds to each field.
   - If the date is not being imported correctly (the green date is how Actual interprets the date), you can change the date format to match your CSV file. If your date format is not shown in the dropdown, check that the date column is correctly selected from your CSV file.
   - If the file can't be imported at all, try changing the CSV delimiter to match your file. (Let us know if your file uses a different delimiter that isn't listed!)
   - You can optionally toggle on "Flip amount" if you want to negate all of the amounts in the CSV file.
   - You can optionally toggle on "Split amount into separate inflow/outflow columns" if your CSV file has separate columns for inflow and outflow amounts (also known as debit and credit.)
   - You can toggle on "Multiply amount" to add a multiplier to all of the amounts in the CSV file. This can be useful if you want to make an approximate currency conversion.
5. Once you're happy with the settings, press **Import**.

<img width="800" alt="The Import transactions (CSV) dialog with a preview of the file, the CSV field mapping, and the date, CSV and amount options" src="/img/transactions/importing-csv@2x.webp" />

## Manually Add Transactions

If desired, you can manually add transactions. This is the most work but allows you to manage accounts that may not work with any other importing mechanism.

1. Open the account to want to add transactions to.
2. Press the **Add New** button.
3. Fill out the transaction and press **Add**.

## Avoiding duplicate transactions

Actual will automatically try to avoid duplicate transactions. This works best with OFX/QFX files since they provide rich data about transactions. They provide an **id** that we can use to avoid importing duplicates.

After checking the **id**, Actual will look for transactions around the same date, with the same amount, and with a similar payee. If it thinks the transaction already exists, it will avoid creating a duplicate. This means you can manually enter a transaction, and later it will be matched when you import it from a file.

It will always favor the imported transaction. If it matches a manually-entered transaction, it will update the date to match the imported transaction. **Keeping dates in sync with your bank is important** as it allows you to compare the balance at any point in time with your bank.

When "Merge with existing transactions" is enabled, a **Reimport deleted transactions** checkbox is also available. When checked (the default for file imports), any transactions that were previously imported and then deleted will be reimported. Disable this option if you do _not_ want deleted transactions to reappear during import.

:::note
The [API](../api/reference.md#importtransactions) defaults `reimportDeleted` to `true` for backward compatibility. If you are importing via the API and want to skip deleted transactions, pass `reimportDeleted: false` explicitly.
:::

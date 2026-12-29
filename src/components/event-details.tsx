import { PublicCopy } from "@/components/public-copy";
import { publicCopyHtml } from "@/lib/crm/announcement-html";
import { biographyParagraphs } from "@/lib/crm/conference-page";
import { linkParts, type PublicDetail, type TicketPrice } from "@/lib/crm/event-detail-rules";

export function TicketPriceList({ prices }: { prices: TicketPrice[] }) {
  return (
    <dl className="max-w-md divide-y divide-line">
      {prices.map((ticket) => (
        <div key={ticket.id} className="flex items-baseline justify-between gap-4 py-2">
          <dt>{ticket.name}</dt>
          <dd className="font-medium tabular-nums">{ticket.price}</dd>
        </div>
      ))}
    </dl>
  );
}

/** HTML as everywhere else on the page. In plain text, a typed web address becomes a link. */
function DetailText({ text }: { text: string }) {
  if (publicCopyHtml(text)) return <PublicCopy text={text} className="mt-2 text-ink-soft" />;
  return (
    <div className="mt-2 space-y-2 text-ink-soft">
      {biographyParagraphs(text).map((line, index) => (
        <p key={index} className="break-words">
          {linkParts(line).map((part, at) =>
            part.href ? (
              <a
                key={at}
                href={part.href}
                target="_blank"
                rel="noreferrer"
                className="text-bronze underline underline-offset-2"
              >
                {part.text}
              </a>
            ) : (
              part.text
            ),
          )}
        </p>
      ))}
    </div>
  );
}

/** Cost and logistics as visitors see them. The caller prints the section heading. */
export function EventDetails({ details }: { details: PublicDetail[] }) {
  return (
    <ul className="mt-6 divide-y divide-line rounded-xl border border-line bg-surface">
      {details.map((detail) => (
        <li key={detail.id} className="px-5 py-4">
          <h3 className="font-display text-xl">{detail.title}</h3>
          {detail.prices.length > 0 ? (
            <div className="mt-2">
              <TicketPriceList prices={detail.prices} />
            </div>
          ) : null}
          {detail.body ? <DetailText text={detail.body} /> : null}
        </li>
      ))}
    </ul>
  );
}

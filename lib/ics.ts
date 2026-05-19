import type { CalendarFeed, NotionPageEvent } from "./types";

function escapeText(value: string) {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

function foldLine(line: string) {
  if (line.length <= 75) {
    return line;
  }

  const chunks: string[] = [];
  let current = line;

  while (current.length > 75) {
    chunks.push(current.slice(0, 75));
    current = ` ${current.slice(75)}`;
  }

  chunks.push(current);
  return chunks.join("\r\n");
}

function dateOnly(value: string) {
  return value.replace(/-/g, "");
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function addHours(date: string, hours: number) {
  return new Date(new Date(date).getTime() + hours * 60 * 60 * 1000).toISOString();
}

function utcDateTime(value: string) {
  return new Date(value).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function eventDates(event: NotionPageEvent) {
  if (event.allDay) {
    return {
      start: `DTSTART;VALUE=DATE:${dateOnly(event.start)}`,
      end: `DTEND;VALUE=DATE:${dateOnly(addDays(event.end ?? event.start, 1))}`
    };
  }

  return {
    start: `DTSTART:${utcDateTime(event.start)}`,
    end: `DTEND:${utcDateTime(event.end ?? addHours(event.start, 1))}`
  };
}

function refreshDuration(seconds: number) {
  if (seconds % 3600 === 0) {
    return `PT${seconds / 3600}H`;
  }

  if (seconds % 60 === 0) {
    return `PT${seconds / 60}M`;
  }

  return `PT${seconds}S`;
}

export function buildCalendar(feed: CalendarFeed, events: NotionPageEvent[]) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Notion Calendar Feed//Next.js//ZH",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(feed.name)}`,
    `X-PUBLISHED-TTL:${refreshDuration(feed.refreshRate)}`,
    `REFRESH-INTERVAL;VALUE=DURATION:${refreshDuration(feed.refreshRate)}`
  ];

  for (const event of events) {
    const dates = eventDates(event);

    lines.push(
      "BEGIN:VEVENT",
      `UID:${event.id}@notion-calendar-feed`,
      `SUMMARY:${escapeText(event.title)}`,
      dates.start,
      dates.end,
      `DTSTAMP:${utcDateTime(new Date().toISOString())}`,
      `LAST-MODIFIED:${utcDateTime(event.lastEditedTime)}`,
      `URL:${event.url}`,
      `DESCRIPTION:${escapeText(event.description)}`
    );

    if (event.location) {
      lines.push(`LOCATION:${escapeText(event.location)}`);
    }

    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return `${lines.map(foldLine).join("\r\n")}\r\n`;
}

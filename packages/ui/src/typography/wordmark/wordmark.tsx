import { createUniqueId, type ComponentProps } from "solid-js"

export function Wordmark(
  props: Pick<ComponentProps<"svg">, "class"> & { fade?: boolean; muted?: boolean; outline?: boolean },
) {
  const mask = createUniqueId()
  const maskGradient = createUniqueId()

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 720 126"
      fill="none"
      classList={{
        [props.class ?? ""]: !!props.class,
        "overflow-visible [&_path]:[vector-effect:non-scaling-stroke]": props.outline,
      }}
    >
      <g opacity={props.muted === false ? 1 : 0.6} class="[[data-color-scheme=dark]_&]:opacity-100">
        <g mask={props.fade === false ? undefined : `url(#${mask})`}>
          <g
            opacity={props.muted === false ? 1 : 0.16 * 0.7}
            fill={props.outline ? "none" : "currentColor"}
            stroke={props.outline ? "currentColor" : undefined}
            stroke-width={props.outline ? 1 : undefined}
          >
            <path
              pathLength={props.outline ? 1 : undefined}
              d="M72 36H18V90H72V108H0V18H72V36Z"
            />
            <path
              pathLength={props.outline ? 1 : undefined}
              d="M135 36H99V108H81V0H99V18H135V36ZM153 108H135V36H153V108Z"
            />
            <path
              pathLength={props.outline ? 1 : undefined}
              d="M234 72H180V90H234V108H162V18H234V72ZM180 54H216V36H180V54Z"
            />
            <path
              pathLength={props.outline ? 1 : undefined}
              d="M243 18H315V108H243V54H297V36H243V18ZM297 72H261V90H297V72Z"
            />
            <path
              pathLength={props.outline ? 1 : undefined}
              d="M342 90H378V36H342V90ZM396 108H342V126H324V18H396V108Z"
            />
            <path
              pathLength={props.outline ? 1 : undefined}
              d="M477 36H423V90H477V108H405V18H477V36Z"
            />
            <path
              pathLength={props.outline ? 1 : undefined}
              d="M540 36H504V90H540V36ZM558 108H486V18H558V108Z"
            />
            <path
              pathLength={props.outline ? 1 : undefined}
              d="M621 36H585V90H621V36ZM639 108H567V18H621V0H639V108Z"
            />
            <path
              pathLength={props.outline ? 1 : undefined}
              d="M720 72H666V90H720V108H648V18H720V72ZM666 54H702V36H666V54Z"
            />
          </g>
        </g>
      </g>
      <defs>
        <mask id={mask} style="mask-type:alpha" maskUnits="userSpaceOnUse" x="0" y="0" width="720" height="126">
          <rect width="720" height="126" fill={`url(#${maskGradient})`} />
        </mask>
        <linearGradient id={maskGradient} x1="360" y1="66" x2="360" y2="126" gradientUnits="userSpaceOnUse">
          <stop stop-color="white" stop-opacity="0.7" />
          <stop offset="1" stop-color="white" stop-opacity="0" />
        </linearGradient>
      </defs>
    </svg>
  )
}

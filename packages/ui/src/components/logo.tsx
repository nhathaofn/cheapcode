import { type ComponentProps } from "solid-js"

export const Mark = (props: { class?: string }) => {
  return (
    <svg
      data-component="logo-mark"
      classList={{ [props.class ?? ""]: !!props.class }}
      viewBox="0 0 16 20"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path data-slot="logo-logo-mark-shadow" d="M12 16H4V8H12V16Z" fill="var(--icon-weak-base)" />
      <path data-slot="logo-logo-mark-o" d="M12 4H4V16H12V4ZM16 20H0V0H16V20Z" fill="var(--icon-strong-base)" />
    </svg>
  )
}

export const Splash = (props: Pick<ComponentProps<"svg">, "ref" | "class">) => {
  return (
    <svg
      ref={props.ref}
      data-component="logo-splash"
      classList={{ [props.class ?? ""]: !!props.class }}
      viewBox="0 0 80 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d="M60 80H20V40H60V80Z" fill="var(--icon-base)" />
      <path d="M60 20H20V80H60V20ZM80 100H0V0H80V100Z" fill="var(--icon-strong-base)" />
    </svg>
  )
}

export const Logo = (props: { class?: string }) => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 240 42"
      fill="none"
      classList={{ [props.class ?? ""]: !!props.class }}
    >
      <g>
        <path d="M24 30H6V18H24V30Z" fill="var(--icon-weak-base)" />
        <path d="M24 12H6V30H24V36H0V6H24V12Z" fill="var(--icon-base)" />
        <path d="M45 36H33V18H45V36Z" fill="var(--icon-weak-base)" />
        <path d="M45 12H33V36H27V0H33V6H45V12ZM51 36H45V12H51V36Z" fill="var(--icon-base)" />
        <path d="M78 24V30H60V24H78Z" fill="var(--icon-weak-base)" />
        <path d="M78 24H60V30H78V36H54V6H78V24ZM60 18H72V12H60V18Z" fill="var(--icon-base)" />
        <path d="M99 24V30H87V24H99Z" fill="var(--icon-weak-base)" />
        <path d="M81 6H105V36H81V18H99V12H81V6ZM99 24H87V30H99V24Z" fill="var(--icon-base)" />
        <path d="M126 30H114V18H126V30Z" fill="var(--icon-weak-base)" />
        <path d="M114 30H126V12H114V30ZM132 36H114V42H108V6H132V36Z" fill="var(--icon-base)" />
        <path d="M159 30H141V18H159V30Z" fill="var(--icon-weak-base)" />
        <path d="M159 12H141V30H159V36H135V6H159V12Z" fill="var(--icon-strong-base)" />
        <path d="M180 30H168V18H180V30Z" fill="var(--icon-weak-base)" />
        <path d="M180 12H168V30H180V12ZM186 36H162V6H186V36Z" fill="var(--icon-strong-base)" />
        <path d="M207 30H195V18H207V30Z" fill="var(--icon-weak-base)" />
        <path d="M207 12H195V30H207V12ZM213 36H189V6H207V0H213V36Z" fill="var(--icon-strong-base)" />
        <path d="M240 24V30H222V24H240Z" fill="var(--icon-weak-base)" />
        <path d="M240 24H222V30H240V36H216V6H240V24ZM222 18H234V12H222V18Z" fill="var(--icon-strong-base)" />
      </g>
    </svg>
  )
}

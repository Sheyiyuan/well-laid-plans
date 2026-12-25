export function BrandLogo({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      aria-hidden="true"
      className={className}
    >
      <g fill="var(--wlp-logo-accent, #0EA5E9)">
        <polygon points="17.2,363.3 80.8,374.1 206.5,363.9 351.1,343.4 410.7,318.5 347.0,307.6 201.5,320.1 76.8,338.4" />
        <polygon points="114.9,223.8 133.1,277.8 186.4,355.2 252.2,435.9 299.1,468.2 281.0,414.2 221.6,328.8 161.8,256.1" />
        <polygon points="103.9,253.7 85.3,267.4 64.1,258.3 82.7,244.6" />
        <polygon points="362.9,406.1 347.1,417.9 329.1,409.9 344.9,398.1" />
      </g>
      <polygon
        points="133.9,422.2 119.1,433.4 102.1,425.8 116.9,414.6"
        fill="var(--wlp-logo-mid, #7B8BA0)"
      />
      <polygon
        points="228.0,304.0 269.5,242.6 282.6,175.0 328.9,113.0 344.0,146.7 344.6,102.5 418.2,50.6 474.4,32.5 275.5,248.1"
        fill="var(--wlp-logo-light, #C6D3E0)"
      />
      <polygon
        points="228.0,304.0 279.7,251.9 477.6,35.5 456.6,95.9 404.4,177.3 338.7,236.5 285.7,257.4"
        fill="var(--wlp-logo-dark, #475569)"
      />
    </svg>
  );
}

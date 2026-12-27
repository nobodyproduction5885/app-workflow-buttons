import { type ReactNode, type SVGProps } from "react";
export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
    readonly size?: number | string;
    readonly title?: string;
    readonly decorative?: boolean;
    readonly strokeWidth?: number;
}
export declare function createIcon(displayName: string, content: ReactNode): import("react").ForwardRefExoticComponent<Omit<IconProps, "ref"> & import("react").RefAttributes<SVGSVGElement>>;

export interface Redirect {
    op: '>' | '>>' | '<';
    target: string;
}
export interface Subcommand {
    /** Source text of the subcommand, trimmed, redirections included. */
    text: string;
    /** Words after quote removal; no expansion is performed. */
    argv: string[];
    redirects: Redirect[];
}
export interface SplitResult {
    /** `false` when the command cannot be split with confidence; `subcommands` is then empty. */
    parseable: boolean;
    subcommands: Subcommand[];
}
export declare function splitCommand(command: string): SplitResult;

use rsnbs::song::Song;
use rsnbs::types::TimeAnchor;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let input = &args[1];
    let output = &args[2];
    let limit: u32 = args.get(3).map(|s| s.parse().unwrap()).unwrap_or(200);

    let mut song = Song::open_nbs(input).expect("open nbs");
    song.notes.retain(|pos, _| pos.into_tick() < limit);
    song.header.song_length = limit;
    song.save_nbs(output).expect("save nbs");
    println!("notes={} limit={}", song.notes.len(), limit);
}

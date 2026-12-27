//! Mayhem desktop shell: the native commands the UI (app/src/suite) calls for robot logs,
//! project files, the robot repo review, the sim proof and deploys. Updates are checked and
//! installed from the UI (app/src/updater.ts).

mod logs;
mod log_compact;
mod log_merge;
mod team_auth;
mod projects;
mod opener;
mod review;
mod github;
mod pull;
mod review_sim;
mod deploy;
mod assets3d;
mod hoot;
mod studio_io;
mod video;
mod cameras;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // ssh runs this program to ask for a SystemCore's password (logs.rs).
    if logs::answer_askpass() {
        return;
    }
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![logs::list_robot_logs, logs::list_local_logs, logs::download_robot_log, logs::read_log_file, logs::archive_log_file, logs::reveal_log_file, logs::delete_library_file, logs::upload_team_log, logs::list_team_logs, logs::move_team_logs, logs::rename_team_log_folder, logs::team_dashboards, logs::download_team_log, team_auth::team_sign_in_start, team_auth::team_sign_in_finish, team_auth::team_sign_in_cancel, team_auth::team_account, team_auth::team_use_token, team_auth::team_sign_out, projects::read_suite_project, projects::suite_project_stamp, projects::write_suite_project, projects::generated_header, projects::write_generated_header, opener::take_opened_projects, review::review_git_root, review::review_repo, review::review_snapshot, review::review_write_file, review::review_commits, review::review_history, review::review_branches, review::review_reaches, review::review_proofs, review::review_proof_save, github::review_pr, github::review_pr_merge, github::review_update_main, pull::review_pull, review_sim::review_sim_prepare, review_sim::review_sim_run, deploy::robot_build_info, deploy::robot_deploy, assets3d::ascope_assets, assets3d::ascope_model, assets3d::ascope_downloads, assets3d::ascope_download, assets3d::save_replay_video, hoot::hoot_convert, hoot::hoot_output, hoot::ctre_license_accepted, hoot::accept_ctre_license, studio_io::studio_save_file, studio_io::phoenix_request, video::video_download, video::video_status, video::video_cancel, video::video_read, video::tba_get, video::video_titles, review_sim::sim_session_start, review_sim::sim_session_send, review_sim::sim_session_stop, review_sim::sim_session_running, assets3d::ascope_fetch_field, cameras::orion_recordings, cameras::orion_cameras, cameras::orion_export, cameras::orion_export_state, cameras::camera_download, cameras::camera_job, cameras::camera_cancel, cameras::camera_list, cameras::camera_frame_times, cameras::camera_delete])
        .register_asynchronous_uri_scheme_protocol(cameras::SCHEME, |ctx, request, responder| cameras::protocol(ctx.app_handle(), request, responder))
        .manage(opener::Pending::default())
        .setup(|app| {
            opener::open_paths(app.handle(), opener::launch_paths());
            Ok(())
        })
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .build(tauri::generate_context!())
        .expect("error while running Mayhem")
        .run(|_app, _event| {
            // Files (`open -a Mayhem robot.mayhem.json`) and mayhem:// links reach the running app.
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            if let tauri::RunEvent::Opened { urls } = &_event {
                opener::open_paths(_app, urls.iter().filter_map(opener::project_path).collect());
            }
            if let tauri::RunEvent::Exit = &_event {
                review_sim::stop_all_sessions();
            }
        });
}
